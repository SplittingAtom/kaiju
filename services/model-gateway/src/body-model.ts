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
      /**
       * The request asks for something other than the client's own tools (KOBE-1179): a tool whose
       * type is not on its API's allow list ({@link CLIENT_TOOLS}; for Gemini a tool member other
       * than `functionDeclarations`), wherever a request can declare or choose a tool, or a
       * top-level field that turns a provider's tool on ({@link PROVIDER_TOOL_FIELDS}).
       */
      readonly providerTools: boolean;
      /** Audio (or any output kind but text and images) asked for as output (KOBE-1179). */
      readonly audioOutput: boolean;
      /** Inline audio in Gemini `contents`, which Bifrost serves as a transcription (KOBE-1179). */
      readonly audioInput: boolean;
      /**
       * A message or input item that sets a reasoning effort of its own (KOBE-1179): Responses'
       * `configuration_update`, or `output_config` on a message.
       */
      readonly reasoningUpdate: boolean;
      /** Gemini's `cachedContent`: content and tools the request itself does not show. */
      readonly cachedContent: boolean;
      /**
       * An image, file, audio or video given by address instead of inline (KOBE-1179): whoever reads
       * the request would have to fetch it. Judged by what inline data looks like (a `data:` URL or
       * base64), so any other value counts. A provider's file id is not an address.
       */
      readonly remoteInput: boolean;
      /**
       * Content the provider stored earlier (KOBE-1179): Responses' `prompt`, `conversation`,
       * `previous_response_id`, or an input item that only names a stored one.
       */
      readonly storedReference: boolean;
      /**
       * A tier, speed or region other than the provider's standard one (KOBE-1181): Kaiju's prices
       * are the standard tier's. Any value not in {@link STANDARD_SERVICE} counts, and any
       * occurrence of a repeated key counts.
       */
      readonly otherTier: boolean;
      /**
       * A prompt cache lifetime other than the one Kaiju's cache write price is for (KOBE-1185), in
       * any place a request can set one. Any value not in {@link STANDARD_LIFETIMES} counts.
       */
      readonly longCache: boolean;
    }
  | { readonly ok: false; readonly reason: "not_json_object" | "duplicate_model" | "bad_model" };

/** The API whose tool shapes a body is read by. */
export type BodyApi = "chat" | "responses" | "messages" | "gemini";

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
/**
 * The tool types a request may declare: the ones the client runs itself (KOBE-1179). Compared as
 * sent, since providers read them so. Any other type is refused, a new one included.
 *
 * - `namespace` groups tools, each judged on its own; `tool_search` counts only with
 *   `execution: "client"` (checked where it is read).
 * - Messages tools without a type are the client's; `bash_*`, `text_editor_*` and `memory_*` are
 *   Anthropic's schemas for tools the client runs.
 * - Gemini tools have no type: only `functionDeclarations` is accepted.
 */
const CLIENT_TOOLS: Readonly<Record<Exclude<BodyApi, "gemini">, RegExp>> = {
  chat: /^(?:function|custom)$/,
  responses: /^(?:function|custom|namespace|tool_search)$/,
  messages: /^(?:custom|(?:bash|text_editor|memory)_[0-9]{8})$/,
};
const GEMINI_FUNCTIONS = new Set(["functiondeclarations", "function_declarations"]);
/** What a tool choice may name: a mode, or one of the client's tools. */
const TOOL_CHOICES = /^(?:auto|any|none|required|tool|function|custom|allowed_tools)$/;
/** Top-level fields that turn on a tool the provider runs, without an entry in `tools`. */
const PROVIDER_TOOL_FIELDS = new Set([
  "web_search_options",
  "mcp_servers",
  "container",
  "plugins",
  "gemini_native_tools",
  "search_parameters",
  "enable_search",
]);
const CACHED_CONTENT_KEYS = new Set(["cachedcontent", "cached_content"]);
const SPEECH_KEYS = new Set(["speechconfig", "speech_config"]);
const INLINE_DATA_KEYS = new Set(["inlinedata", "inline_data"]);
const FILE_DATA_KEYS = new Set(["filedata", "file_data"]);
const FILE_URI_KEYS = new Set(["fileuri", "file_uri"]);
const FUNCTION_RESPONSE_KEYS = new Set(["functionresponse", "function_response"]);
const SYSTEM_INSTRUCTION_KEYS = new Set(["systeminstruction", "system_instruction"]);
const STORED_KEYS = new Set(["prompt", "conversation", "previous_response_id"]);
/** Block members that hold an address or a `data:` URL, as a string or as an object's `url`. */
const URL_KEYS = new Set(["url", "image_url", "file_url", "audio_url", "video_url"]);
/** The kinds of a Messages source whose data is in the request; a `url` one is judged by its url. */
const INLINE_SOURCES = new Set(["base64", "text", "content", "content_block", "file", "url"]);
const MIME_KEYS = new Set(["mimetype", "mime_type"]);
/**
 * Top-level fields that choose how a provider serves (and prices) a call, by lower-case name, with
 * the values that mean its standard service. A new value is refused until it is decided on here.
 */
const TIERS = new Set(["auto", "default", "standard", "standard_only"]);
const GEOS = new Set(["global"]);
const STANDARD_SERVICE: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ["service_tier", TIERS],
  ["servicetier", TIERS],
  ["speed", new Set(["standard"])],
  ["inference_geo", GEOS],
  ["inferencegeo", GEOS],
]);
/**
 * Fields that mark a prompt to cache, by lower-case name, with the lifetime the catalog's one cache
 * write price is for. Longer ones cost more to write (Anthropic's `1h`, OpenAI's `12h`).
 */
const MARKER_LIFETIMES = new Set(["5m"]);
const OPENAI_LIFETIMES = new Set(["30m"]);
const STANDARD_LIFETIMES: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ["cache_control", MARKER_LIFETIMES],
  ["cachepoint", MARKER_LIFETIMES],
  ["prompt_cache_options", OPENAI_LIFETIMES],
  ["prompt_cache_breakpoint", OPENAI_LIFETIMES],
]);
const CACHE_KEYS = [...STANDARD_LIFETIMES.keys()];
/** Values that leave a field off. */
const UNSET = /^(?:null|false|\[\s*\])$/;

const keyLengths = (...names: readonly string[]): readonly number[] => [
  ...new Set(names.map((name) => name.length)),
];
/** The keys read in each place: a plain key of another length is not decoded. */
const TOOL_KEY_LENGTHS = keyLengths(
  ...["type", "tools", "execution", "allowed_callers"],
  ...CACHE_KEYS,
);
const CHOICE_KEY_LENGTHS = keyLengths("type", "tools", "allowed_tools");
const BLOCK_KEY_LENGTHS = keyLengths(
  ...["type", "role", "tool", "tools", "tool_changes", "content", "output", "outputs"],
  ...["output_config", "source", "file", "file_data", "input_audio", "tool_calls", ...URL_KEYS],
  ...CACHE_KEYS,
);
const PART_KEY_LENGTHS = keyLengths(
  ...INLINE_DATA_KEYS,
  ...FILE_DATA_KEYS,
  ...FUNCTION_RESPONSE_KEYS,
);
/** Members that hold content blocks: a tool result's, an output's, a file part's. */
const BLOCK_LISTS = new Set(["content", "output", "outputs", "tool_changes", "file"]);
const DATA_URL = Buffer.from("data:");
/** How much of a base64 value is looked at: an address shows itself in its first characters. */
const BASE64_PREFIX = 64;
/** Tools and content nest a few levels today; deeper than this is refused as malformed. */
const MAX_TOOL_DEPTH = 16;

class Malformed extends Error {}

export function topLevelModel(body: Buffer, api: BodyApi): BodyModel {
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
  let providerTools = false;
  let audioOutput = false;
  let audioInput = false;
  let reasoningUpdate = false;
  let cachedContent = false;
  let remoteInput = false;
  let storedReference = false;
  let otherTier = false;
  let longCache = false;
  const isNull = (): boolean => raw() === "null";
  /** A service field: unset, or one of its `standard` values. */
  const serviceField = (standard: ReadonlySet<string>) => {
    if (body[i] !== QUOTE) otherTier = !isNull() || otherTier;
    else if (!text((t) => standard.has(t))) otherTier = true;
  };
  /** A cache marker or cache options: the `standard` lifetime, or none named. */
  const cacheField = (standard: ReadonlySet<string>) =>
    members((name) => {
      if (name !== "ttl") value();
      else if (body[i] !== QUOTE) longCache = !isNull() || longCache;
      else if (!text((t) => standard.has(t))) longCache = true;
    });
  /** Skips a member's value, reading it first when it is about the prompt cache. */
  const other = (name: string) => {
    const lifetimes = STANDARD_LIFETIMES.get(name);
    if (lifetimes === undefined) value();
    else cacheField(lifetimes);
  };
  const nested = (depth: number) => {
    if (depth > MAX_TOOL_DEPTH) throw new Malformed();
  };
  /** A list of tools (or one tool); `null` declares none. */
  const toolList = (depth: number) => {
    if (body[i] === 0x5b || body[i] === 0x7b) elements(() => tool(depth));
    else if (!isNull()) providerTools = true;
  };
  /** One declared tool, judged by its API's shape: anything not known as the client's counts. */
  const tool = (depth: number) => {
    nested(depth);
    if (body[i] !== 0x7b) {
      value();
      providerTools = true;
      return;
    }
    if (api === "gemini") {
      members((name) => {
        if (GEMINI_FUNCTIONS.has(name)) value();
        else if (!isNull()) providerTools = true;
      });
      return;
    }
    let typed = false;
    let search = false;
    let clientRun = false;
    let otherRun = false;
    members((name) => {
      if (name === "type") {
        if (body[i] !== QUOTE) {
          if (!isNull()) providerTools = true;
          return;
        }
        const [vs, ve] = string();
        const type = decode(vs, ve);
        typed = true;
        search ||= type === "tool_search";
        imageOutput ||= IMAGE_TOOL.test(type.toLowerCase());
        providerTools ||= !CLIENT_TOOLS[api].test(type);
      } else if (name === "tools") {
        toolList(depth + 1);
      } else if (name === "execution") {
        if (text((t) => t === "client")) clientRun = true;
        else otherRun = true;
      } else if (name === "allowed_callers") {
        // Who may call the tool: only the model itself, never code the provider runs.
        elements(() => {
          const vs = i;
          if (!text((t) => t === "direct") && body[vs] !== 0x6e) providerTools = true;
        });
      } else {
        other(name);
      }
    }, TOOL_KEY_LENGTHS);
    if ((!typed && api !== "messages") || (search && (!clientRun || otherRun))) {
      providerTools = true;
    }
  };
  /** A tool choice: a mode or a tool by name, or a list of the declared tools it allows. */
  const toolChoice = () =>
    members((name) => {
      if (name === "type") {
        text((t) => {
          imageOutput ||= IMAGE_TOOL.test(t);
          providerTools ||= !TOOL_CHOICES.test(t);
          return true;
        });
      } else if (name === "tools") {
        toolList(1);
      } else if (name === "allowed_tools") {
        members((inner) => {
          if (inner === "tools") toolList(1);
          else value();
        }, CHOICE_KEY_LENGTHS);
      } else {
        value();
      }
    }, CHOICE_KEY_LENGTHS);
  /** Whether the string at `i` is empty or a `data:` URL, by its first bytes only. */
  const isDataUrl = (): boolean =>
    body[i + 1] === QUOTE || body.subarray(i + 1, i + 1 + DATA_URL.length).equals(DATA_URL);
  /** A member that takes an address: only a `data:` URL is inline. */
  const url = () => {
    if (body[i] === QUOTE) {
      if (!isDataUrl()) remoteInput = true;
      string();
    } else if (body[i] === 0x7b) {
      members((name) => {
        if (name === "url" && body[i] !== 0x7b) {
          url();
        } else {
          value();
          if (name === "url") remoteInput = true;
        }
      });
    } else if (!isNull()) {
      remoteInput = true;
    }
  };
  /** A member that takes bytes: base64 (judged by its first characters) or a `data:` URL. */
  const base64 = () => {
    if (body[i] !== QUOTE) {
      if (!isNull()) remoteInput = true;
      return;
    }
    const inline = isDataUrl();
    const [vs, ve] = string();
    if (inline) return;
    const prefix = body.toString("latin1", vs, Math.min(ve, vs + BASE64_PREFIX));
    if (!/^(?:[A-Za-z0-9+/=_-]|\\[/nr]|\\$)*$/.test(prefix)) remoteInput = true;
  };
  /** A Messages source: `url` counts whatever the type says, and a `content` one holds blocks. */
  const source = (depth: number) =>
    members((name) => {
      if (name === "url") url();
      else if (name === "content") blocks(depth + 1);
      else if (name === "type") {
        const unset = body[i] === 0x6e;
        if (!text((t) => INLINE_SOURCES.has(t)) && !unset) remoteInput = true;
      } else value();
    });
  /**
   * A message, a Responses input item or a content block: the tools it declares, the effort it sets
   * and the media it holds. Text, tool input and arguments are skipped.
   */
  const block = (depth: number, input: boolean) => {
    const isObject = body[i] === 0x7b;
    // As Go reads repeated keys: the last one counts, and null or "" is unset.
    let typed = false;
    let hasRole = false;
    const isSet = () => body[i] === QUOTE && body[i + 1] !== QUOTE;
    members((name) => {
      if (name === "type") {
        typed = isSet();
        text((t) => {
          reasoningUpdate ||= t === "configuration_update";
          storedReference ||= t === "item_reference";
          return true;
        });
      } else if (name === "role") {
        hasRole = isSet();
        value();
      } else if (name === "tools") toolList(1);
      else if (name === "output_config") reasoningUpdate = !isNull() || reasoningUpdate;
      else if (name === "tool") {
        members((inner) => {
          if (inner === "definition") toolList(1);
          else value();
        });
      } else if (URL_KEYS.has(name)) url();
      else if (name === "file_data") base64();
      else if (name === "input_audio") {
        members((inner) => {
          if (inner === "data") base64();
          else value();
        });
      } else if (name === "source") source(depth);
      else if (BLOCK_LISTS.has(name)) blocks(depth + 1);
      else if (name === "tool_calls") elements(() => members(other));
      else other(name);
    }, BLOCK_KEY_LENGTHS);
    // An input item without a type or a role is read as the id of a stored one.
    if (input && isObject && !typed && !hasRole) storedReference = true;
  };
  const blocks = (depth: number) => {
    nested(depth);
    elements(() => block(depth, false));
  };
  /** Gemini parts: inline data by its media type; a file by its URI is never inline. */
  const parts = (depth: number) => {
    nested(depth);
    elements(() =>
      members((name) => {
        if (INLINE_DATA_KEYS.has(name)) {
          members((k) => {
            if (MIME_KEYS.has(k)) audioInput = text((m) => /^\s*audio\//.test(m)) || audioInput;
            else value();
          });
        } else if (FILE_DATA_KEYS.has(name)) {
          members((k) => {
            if (FILE_URI_KEYS.has(k)) remoteInput = !isNull() || remoteInput;
            else value();
          });
        } else if (FUNCTION_RESPONSE_KEYS.has(name)) {
          members((k) => {
            if (k === "parts") parts(depth + 1);
            else value();
          });
        } else {
          value();
        }
      }, PART_KEY_LENGTHS),
    );
  };
  const geminiContent = () =>
    members((name) => {
      if (name === "parts") parts(1);
      else value();
    });
  const modalities = () =>
    elements(() => {
      if (body[i] !== QUOTE) {
        if (!isNull()) audioOutput = true;
        return;
      }
      const [vs, ve] = string();
      const kind = decode(vs, ve).toLowerCase();
      if (kind.includes("image")) imageOutput = true;
      else if (kind !== "text") audioOutput = true;
    });
  /** Image settings: any value but `null` asks for an image. */
  const imageSettings = () => {
    if (!isNull()) imageOutput = true;
  };
  const responseFormat = () =>
    members((name) => {
      if (name === "image") imageSettings();
      else if (name === "audio") audioOutput = !isNull() || audioOutput;
      else if (name === "type") {
        text((t) => {
          imageOutput ||= t === "image";
          audioOutput ||= t === "audio";
          return true;
        });
      } else value();
    });
  /** Gemini's generation config: its output cap, candidate count and output kind matter. */
  const generationConfig = () =>
    members((name) => {
      if (NESTED_MAX_KEYS.has(name)) noteMax(raw());
      else if (CHOICE_KEYS.has(name)) noteChoices(raw());
      else if (MODALITY_KEYS.has(name)) modalities();
      else if (IMAGE_CONFIG_KEYS.has(name)) imageSettings();
      else if (FORMAT_KEYS.has(name)) responseFormat();
      else if (SPEECH_KEYS.has(name)) audioOutput = !isNull() || audioOutput;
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
        const standard = STANDARD_SERVICE.get(name);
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
        } else if (standard !== undefined) {
          serviceField(standard);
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
          toolList(1);
        } else if (name === "tool_choice") {
          toolChoice();
        } else if (name === "input" || name === "messages") {
          elements(() => block(1, name === "input"));
        } else if (name === "system") {
          blocks(1);
        } else if (name === "contents") {
          elements(geminiContent);
        } else if (SYSTEM_INSTRUCTION_KEYS.has(name)) {
          elements(geminiContent);
        } else if (STORED_KEYS.has(name)) {
          storedReference = !isNull() || storedReference;
        } else if (PROVIDER_TOOL_FIELDS.has(name)) {
          providerTools = !UNSET.test(raw()) || providerTools;
        } else if (CACHED_CONTENT_KEYS.has(name)) {
          cachedContent = !isNull() || cachedContent;
        } else if (name === "audio") {
          audioOutput = !isNull() || audioOutput;
        } else if (name === "modalities") {
          modalities();
        } else if (name === "response_format") {
          responseFormat();
        } else {
          other(name);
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
      providerTools,
      audioOutput,
      audioInput,
      reasoningUpdate,
      cachedContent,
      remoteInput,
      storedReference,
      otherTier,
      longCache,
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
