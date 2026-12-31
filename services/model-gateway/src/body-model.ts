/**
 * The top-level `"model"` of a JSON request body (KOBE-40 review): scanned structurally (strings,
 * escapes and nesting tracked) so a `"model"` inside a message or a nested object never counts,
 * and without building the whole object (bodies may be megabytes of images). The body must be a
 * JSON object; more than one top-level key that decodes to `model` in any letter case is refused
 * (Bifrost's Go decoder matches keys case-insensitively and takes the last; others take the first).
 */
export type BodyModel =
  | {
      readonly ok: true;
      readonly model: string | undefined;
      /**
       * Whether the request streams: the last top-level key that decodes to `stream` in any case
       * (Go's rule, as for `model`) has the literal value `true` (KOBE-43 usage reporting).
       */
      readonly stream: boolean;
      /** Responses' `background: true` (deferred work billed later; KOBE-43 refuses it). */
      readonly background: boolean;
      /**
       * The output cap the request asks for: top-level `max_tokens`, `max_output_tokens` or
       * `max_completion_tokens`, or Gemini's `generationConfig.maxOutputTokens` (also
       * `generation_config.max_output_tokens`); the largest. A value that is not a plain whole
       * number (`1e5`, `65536.0`, a string) counts as unbounded (`Infinity`): what the upstream
       * may read differently is charged at the ceiling.
       */
      readonly maxOutputTokens: number | undefined;
      /** How many answers the request asks for (`n`, Gemini's `candidateCount`); at least 1. */
      readonly choices: number;
      /**
       * A top-level `fallbacks` (any case): Bifrost would retry the call on other models, past
       * the shim's per-model checks (KOBE-260 review S5), so sandbox calls with it are refused.
       */
      readonly fallbacks: boolean;
      /**
       * The request asks for image output (KOBE-1178); the gateway accepts text output only. Read
       * from the fields Bifrost v2.9.2 forwards: an image generation tool in `tools`, in a tool
       * namespace, in the `tools` of a Responses input item or in `tool_choice`; `modalities` with
       * an image; `response_format` of an image; Gemini's `responseModalities`, `imageConfig` and
       * `responseFormat.image`. Keys and values count in any letter case, and any occurrence of a
       * repeated key counts. Message text, tool names, descriptions, schemas and arguments never do.
       */
      readonly imageOutput: boolean;
    }
  | { readonly ok: false; readonly reason: "not_json_object" | "duplicate_model" | "bad_model" };

const isWs = (c: number | undefined): boolean =>
  c === 0x20 || c === 0x0a || c === 0x0d || c === 0x09;
const QUOTE = 0x22;
const BACKSLASH = 0x5c;
const MAX_MODEL = 200;
const MAX_MODEL_KEY_RAW = 30;
/** Longest raw key decoded for the request facts (a 30-character name, fully `\uXXXX`-escaped). */
const MAX_FACT_KEY_RAW = 180;
const TRUE = Buffer.from("true");
const MAX_OUTPUT_KEYS = new Set(["max_tokens", "max_output_tokens", "max_completion_tokens"]);
const NUMBER = /^[0-9]{1,12}$/;
/** Answers charged for a request whose `n` / `candidateCount` cannot be read plainly. */
export const MAX_CHOICES = 16;
const CONFIG_KEYS = new Set(["generationconfig", "generation_config"]);
const NESTED_MAX_KEYS = new Set(["maxoutputtokens", "max_output_tokens"]);
const CHOICE_KEYS = new Set(["candidatecount", "candidate_count"]);
const MODALITY_KEYS = new Set(["responsemodalities", "response_modalities"]);
const IMAGE_CONFIG_KEYS = new Set(["imageconfig", "image_config"]);
const FORMAT_KEYS = new Set(["responseformat", "response_format"]);
/** A tool type of a provider's image generation, dated or vendor-prefixed forms included. */
const IMAGE_TOOL = /image_?gen/;
/** The keys read in a tool and in an input item: a plain key of another length is not decoded. */
const TOOL_KEY_LENGTHS: readonly number[] = ["type".length, "tools".length];
/** Tools nest once today (a namespace's); deeper than this is refused as malformed. */
const MAX_TOOL_DEPTH = 16;

class Malformed extends Error {}

export function topLevelModel(body: Buffer): BodyModel {
  let i = 0;
  const n = body.length;
  const ws = () => {
    while (i < n && isWs(body[i])) i++;
  };
  const expect = (ch: number) => {
    if (body[i] !== ch) throw new Malformed();
    i++;
  };
  /** Skips a string starting at `i` (on its opening quote); returns its raw bytes' range. */
  const string = (): [number, number] => {
    expect(QUOTE);
    const start = i;
    while (i < n) {
      const c = body[i] as number;
      if (c === BACKSLASH) i += 2;
      else if (c === QUOTE) return [start, i++];
      else if (c < 0x20) throw new Malformed();
      else i++;
    }
    throw new Malformed();
  };
  /** Skips any JSON value (nesting counted iteratively, strings skipped). */
  const value = () => {
    ws();
    const c = body[i];
    if (c === QUOTE) {
      string();
      return;
    }
    if (c === 0x7b || c === 0x5b) {
      let depth = 0;
      while (i < n) {
        const d = body[i] as number;
        if (d === QUOTE) {
          string();
          continue;
        }
        if (d === 0x7b || d === 0x5b) depth++;
        else if (d === 0x7d || d === 0x5d) {
          depth--;
          if (depth === 0) {
            i++;
            return;
          }
        }
        i++;
      }
      throw new Malformed();
    }
    const start = i;
    for (; i < n; i++) {
      const d = body[i];
      if (d === 0x2c || d === 0x7d || d === 0x5d || isWs(d)) break;
    }
    if (i === start) throw new Malformed();
  };
  const decode = (start: number, end: number): string =>
    JSON.parse(body.subarray(start - 1, end + 1).toString("utf8")) as string;
  /**
   * Go's JSON decoding (Bifrost) matches keys case-insensitively and takes the last match, so
   * every key that decodes to "model" in any case counts. "model" is 5 characters, at most 6 raw
   * bytes each (`\uXXXX`): longer raw keys cannot be it and are not decoded.
   */
  const isModelKey = (start: number, end: number): boolean =>
    end - start <= MAX_MODEL_KEY_RAW && decode(start, end).toUpperCase().toLowerCase() === "model";
  /**
   * A key's name in lower case (Go's case-insensitive match), or "" when too long to matter or,
   * for a key without escapes, of none of the given `lengths`.
   */
  const keyName = (start: number, end: number, lengths?: readonly number[]): string => {
    if (end - start > MAX_FACT_KEY_RAW) return "";
    for (let k = start; k < end; k++) {
      const c = body[k] as number;
      if (c === BACKSLASH || c >= 0x80) return decode(start, end).toUpperCase().toLowerCase();
    }
    // Plain ASCII, as nearly every key is: no JSON decoding (input items have many keys).
    if (lengths !== undefined && !lengths.includes(end - start)) return "";
    return body.toString("latin1", start, end).toLowerCase();
  };
  /** A value's raw text (any JSON value; strings keep their quotes). */
  const raw = (): string => {
    const vs = i;
    value();
    return body.subarray(vs, i).toString("latin1");
  };
  /** A plain whole number, `null` (unset) or anything else (read as unbounded). */
  const whole = (text: string): number | null =>
    text === "null" ? null : NUMBER.test(text) ? Number(text) : Number.POSITIVE_INFINITY;
  let maxOutput: number | undefined;
  let choices = 1;
  const noteMax = (text: string) => {
    const n = whole(text);
    if (n !== null) maxOutput = Math.max(maxOutput ?? 0, n);
  };
  const noteChoices = (text: string) => {
    const n = whole(text);
    if (n !== null) choices = Math.max(choices, Math.min(n, MAX_CHOICES));
  };
  /**
   * Walks an object's members; `member` must consume the value it is called on. A value of
   * another type is skipped.
   */
  const members = (member: (name: string) => void, lengths?: readonly number[]) => {
    if (body[i] !== 0x7b) {
      value();
      return;
    }
    i++;
    ws();
    if (body[i] === 0x7d) {
      i++;
      return;
    }
    for (;;) {
      ws();
      const [ks, ke] = string();
      ws();
      expect(0x3a);
      ws();
      member(keyName(ks, ke, lengths));
      ws();
      if (body[i] === 0x2c) {
        i++;
        continue;
      }
      expect(0x7d);
      return;
    }
  };
  /** Walks an array's elements like {@link members}; a value of another type is one element. */
  const elements = (element: () => void) => {
    if (body[i] !== 0x5b) {
      element();
      return;
    }
    i++;
    ws();
    if (body[i] === 0x5d) {
      i++;
      return;
    }
    for (;;) {
      ws();
      element();
      ws();
      if (body[i] === 0x2c) {
        i++;
        continue;
      }
      expect(0x5d);
      return;
    }
  };
  let imageOutput = false;
  /** Whether the value is a string that `matches` in lower case. */
  const text = (matches: (value: string) => boolean): boolean => {
    if (body[i] !== QUOTE) {
      value();
      return false;
    }
    const [vs, ve] = string();
    return matches(decode(vs, ve).toLowerCase());
  };
  /** A tool, or a tool choice (whose `tools` are the allowed ones). */
  const tool = (depth: number) => {
    if (depth > MAX_TOOL_DEPTH) throw new Malformed();
    members((name) => {
      if (name === "type") imageOutput = text((t) => IMAGE_TOOL.test(t)) || imageOutput;
      else if (name === "tools") elements(() => tool(depth + 1));
      else value();
    }, TOOL_KEY_LENGTHS);
  };
  /** A Responses input item: some types declare tools; its content is never read. */
  const inputItem = () =>
    members((name) => {
      if (name === "tools") elements(() => tool(1));
      else value();
    }, TOOL_KEY_LENGTHS);
  const modalities = () =>
    elements(() => {
      imageOutput = text((m) => m.includes("image")) || imageOutput;
    });
  /** Image settings: any value but `null` asks for an image. */
  const imageSettings = () => {
    if (raw() !== "null") imageOutput = true;
  };
  const responseFormat = () =>
    members((name) => {
      if (name === "image") imageSettings();
      else if (name === "type") imageOutput = text((t) => t === "image") || imageOutput;
      else value();
    });
  /** Gemini's generation config: its output cap, candidate count and output kind matter. */
  const generationConfig = () =>
    members((name) => {
      if (NESTED_MAX_KEYS.has(name)) noteMax(raw());
      else if (CHOICE_KEYS.has(name)) noteChoices(raw());
      else if (MODALITY_KEYS.has(name)) modalities();
      else if (IMAGE_CONFIG_KEYS.has(name)) imageSettings();
      else if (FORMAT_KEYS.has(name)) responseFormat();
      else value();
    });

  try {
    ws();
    expect(0x7b);
    ws();
    let model: string | undefined;
    let seen = false;
    let stream = false;
    let background = false;
    let fallbacks = false;
    if (body[i] === 0x7d) {
      i++;
    } else {
      for (;;) {
        ws();
        const [ks, ke] = string();
        const isModel = isModelKey(ks, ke);
        const name = isModel ? "model" : keyName(ks, ke);
        ws();
        expect(0x3a);
        ws();
        if (isModel) {
          if (seen) return { ok: false, reason: "duplicate_model" };
          seen = true;
          if (body[i] !== QUOTE) {
            return { ok: false, reason: "bad_model" };
          }
          const [vs, ve] = string();
          if (ve - vs > MAX_MODEL * 6) return { ok: false, reason: "bad_model" };
          model = decode(vs, ve);
          if (model.length === 0 || model.length > MAX_MODEL)
            return { ok: false, reason: "bad_model" };
        } else if (name === "stream" || name === "background") {
          const vs = i;
          value();
          const isTrue = body.subarray(vs, i).equals(TRUE);
          if (name === "stream") stream = isTrue;
          else background = isTrue;
        } else if (MAX_OUTPUT_KEYS.has(name)) {
          noteMax(raw());
        } else if (name === "n") {
          noteChoices(raw());
        } else if (name === "fallbacks") {
          fallbacks = true;
          value();
        } else if (CONFIG_KEYS.has(name)) {
          generationConfig();
        } else if (name === "tools") {
          elements(() => tool(1));
        } else if (name === "tool_choice") {
          tool(1);
        } else if (name === "input") {
          elements(inputItem);
        } else if (name === "modalities") {
          modalities();
        } else if (name === "response_format") {
          responseFormat();
        } else {
          value();
        }
        ws();
        if (body[i] === 0x2c) {
          i++;
          continue;
        }
        expect(0x7d);
        break;
      }
    }
    ws();
    if (i !== n) throw new Malformed();
    return {
      ok: true,
      model,
      stream,
      background,
      maxOutputTokens: maxOutput,
      choices,
      fallbacks,
      imageOutput,
    };
  } catch (err) {
    if (err instanceof Malformed || err instanceof SyntaxError) {
      return { ok: false, reason: "not_json_object" };
    }
    throw err;
  }
}

/**
 * A Chat Completions body that streams, with `stream_options.include_usage` forced on (KOBE-43):
 * appended as the object's last member, which Go's decoder (Bifrost) takes over any earlier
 * `stream_options` in any letter case. Without it OpenAI-style streams carry no usage report.
 * `body` must be a JSON object already accepted by {@link topLevelModel}.
 */
export function withStreamUsage(body: Buffer): Buffer {
  let end = body.length - 1;
  while (end >= 0 && isWs(body[end])) end--;
  if (body[end] !== 0x7d) return body;
  let start = end - 1;
  while (start >= 0 && isWs(body[start])) start--;
  const empty = body[start] === 0x7b;
  return Buffer.concat([
    body.subarray(0, end),
    Buffer.from(`${empty ? "" : ","}"stream_options":{"include_usage":true}}`),
  ]);
}
