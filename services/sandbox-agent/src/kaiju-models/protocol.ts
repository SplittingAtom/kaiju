/**
 * What kaiju-sandbox-agent and the kaiju-models Pi extension share (KOBE-41): the model file the
 * agent maintains for each Pi process and the environment variable naming it. Kept here (not in
 * `@kaiju/protocol`) because the extension ships on its own and imports only node builtins and its
 * own files; `protocol.test.ts` pins the copies of `@kaiju/protocol` constants.
 *
 * The file (`KAIJU_MODEL_FILE`, 0600, in the Pi process's private runtime directory) holds the
 * sandbox's current `kobe.model-gateway` session token — the one credential a sandbox is designed
 * to hold (D30: "sandboxes call Bifrost with their session token") — and the active run id. The
 * agent rewrites it atomically on every token rotation and run start/end; the extension reads it
 * for every model request, so a rotated token is used by the next request and never interrupts a
 * streaming call (an HTTP request authenticates once, when it starts).
 */
export const MODEL_FILE_ENV = "KAIJU_MODEL_FILE";
export const MODEL_FILE_VERSION = 1;
/** The Pi provider id; models are selected as `kaiju/<gateway model>`. */
export const KAIJU_PROVIDER_ID = "kaiju";
/**
 * The provider id before the rename (KOBE-827; `@kaiju/protocol` `PRE_RENAME_PROVIDER_ID`): session
 * files written then record `kobe` in their `model_change` entries and answers. Never registered;
 * only read, so a resumed branch on the same model records no switch.
 */
export const PRE_RENAME_PROVIDER_ID = "kobe";

/** Copies of `@kaiju/protocol` values (pinned by protocol.test.ts). */
export const PI_MODEL_APIS = [
  "openai-completions",
  "anthropic-messages",
  "google-generative-ai",
] as const;
export type PiModelApi = (typeof PI_MODEL_APIS)[number];
export const KAIJU_MODEL_ERROR_PREFIX = "kaiju.model_error:";
/** Bound of a model's context window and output limit (`MODEL_LIMITS_MAX_TOKENS`, KOBE-259). */
export const MODEL_LIMITS_MAX_TOKENS = 10_000_000;
export const MODEL_RUN_ERROR_CODES = [
  "model_not_enabled",
  "model_session_revoked",
  "model_throttled",
  "model_unavailable",
  "model_not_configured",
  "model_error",
  "model_budget_exhausted",
  "model_budget_too_small",
] as const;
export type ModelRunErrorCode = (typeof MODEL_RUN_ERROR_CODES)[number];

/**
 * KOBE-118: the run-bound gateway token never touches the model file, the environment or argv.
 * The extension asks for it over Pi's own RPC channel (an `input` dialog with this title, which
 * the agent answers from memory and never relays), once per run, and keeps it in memory.
 */
export const RUN_TOKEN_UI_TITLE = "kaiju.run_token";
/** Request header carrying it (mirrors `RUN_TOKEN_HEADER` in packages/protocol; a test pins it). */
export const RUN_TOKEN_HEADER = "x-kaiju-run-token";
/** The run's id (advisory; mirrors the `x-kaiju-run-id` name the gateway reads). */
export const RUN_ID_HEADER = "x-kaiju-run-id";
/**
 * The names of both before the rename (mirror `LEGACY_HEADER_NAMES` in packages/protocol; a test
 * pins them): sent next to the new ones for one release, so a gateway pod from before the rename
 * still attributes the call during a rolling upgrade (KOBE-749; removed in KOBE-754).
 */
export const LEGACY_RUN_TOKEN_HEADER = "x-kobe-run-token";
export const LEGACY_RUN_ID_HEADER = "x-kobe-run-id";

export interface ModelFileModel {
  /** `<gateway provider>/<model>` (the catalog's `gateway_model`). */
  readonly gateway_model: string;
  readonly api: PiModelApi;
  /**
   * The model's output limit (each call's `max_tokens`) and context window, from `run.start`
   * (KOBE-259). Both or neither; absent when the server sent none (Pi then uses the old defaults).
   */
  readonly max_output_tokens?: number;
  readonly context_window?: number;
  /**
   * Whether the model accepts images (KOBE-1144, the catalog's image input via `run.start`);
   * absent when the server sent nothing: the model is then declared with images, as before.
   */
  readonly accepts_images?: boolean;
}

export interface ModelFileState {
  readonly v: typeof MODEL_FILE_VERSION;
  /** `KAIJU_MODEL_GATEWAY_URL` (http(s), no credentials). */
  readonly gateway_url: string;
  /**
   * The run's model, or null before the first run (a Pi started for `get_entries`). Selected by
   * the extension on Pi's `input` hook, so a model change never restarts Pi.
   */
  readonly model: ModelFileModel | null;
  /** The current `kobe.model-gateway` session token. */
  readonly token: string;
  /** The active run on this Pi (sent as `x-kaiju-run-id`), or null between runs. */
  readonly run_id: string | null;
  /**
   * The run's current span as a W3C `traceparent` (KOBE-274), sent with the run's model calls;
   * null when the run is not traced. Absent in files from older agents (read as null).
   */
  readonly traceparent?: string | null;
}

/** W3C `traceparent`, version 00 (mirrors `traceparentSchema` in packages/protocol). */
const TRACEPARENT = /^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$/;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** `GATEWAY_MODEL_PATTERN`: the wire's own gateway-model limit (KOBE-280). */
export const GATEWAY_MODEL =
  /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}\/[A-Za-z0-9][A-Za-z0-9._:/-]{0,190}$/;
const MAX_TOKEN_CHARS = 8192;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const isTokenCount = (n: unknown): n is number =>
  typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= MODEL_LIMITS_MAX_TOKENS;

/** The model's limits: both or neither, the output below the window (as `run.start` has them). */
function parseLimits(
  model: Record<string, unknown>,
): { readonly max_output_tokens: number; readonly context_window: number } | undefined {
  const { max_output_tokens: output, context_window: window } = model;
  if (output === undefined && window === undefined) return undefined;
  if (!isTokenCount(output) || !isTokenCount(window) || output >= window) {
    throw new Error("model file model limits are invalid");
  }
  return { max_output_tokens: output, context_window: window };
}

/** Parse the model file; throws with the reason on anything but the exact shape. */
export function parseModelFile(text: string): ModelFileState {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error("model file is not JSON");
  }
  if (!isRecord(raw)) throw new Error("model file is not an object");
  if (raw.v !== MODEL_FILE_VERSION) throw new Error("model file version is not supported");
  const gateway = raw.gateway_url;
  if (typeof gateway !== "string" || !/^https?:\/\/[^\s/@]+(?::\d{1,5})?$/.test(gateway)) {
    throw new Error("model file gateway_url is not a plain http(s) origin");
  }
  const model = raw.model;
  if (
    model !== null &&
    (!isRecord(model) ||
      typeof model.gateway_model !== "string" ||
      !GATEWAY_MODEL.test(model.gateway_model) ||
      typeof model.api !== "string" ||
      !(PI_MODEL_APIS as readonly string[]).includes(model.api))
  ) {
    throw new Error("model file model is invalid");
  }
  const limits = model === null ? undefined : parseLimits(model as Record<string, unknown>);
  const images = model === null ? undefined : (model as Record<string, unknown>).accepts_images;
  if (images !== undefined && typeof images !== "boolean") {
    throw new Error("model file model accepts_images is invalid");
  }
  const token = raw.token;
  if (typeof token !== "string" || token.length < 20 || token.length > MAX_TOKEN_CHARS) {
    throw new Error("model file token is invalid");
  }
  const runId = raw.run_id;
  if (runId !== null && (typeof runId !== "string" || !UUID.test(runId))) {
    throw new Error("model file run_id is invalid");
  }
  const traceparent = raw.traceparent ?? null;
  if (traceparent !== null && (typeof traceparent !== "string" || !TRACEPARENT.test(traceparent))) {
    throw new Error("model file traceparent is invalid");
  }
  return {
    v: MODEL_FILE_VERSION,
    gateway_url: gateway,
    model:
      model === null
        ? null
        : {
            gateway_model: model.gateway_model as string,
            api: model.api as PiModelApi,
            ...limits,
            ...(images === undefined ? {} : { accepts_images: images }),
          },
    token,
    run_id: runId === null ? null : runId.toLowerCase(),
    ...(traceparent === null ? {} : { traceparent }),
  };
}

/**
 * The model gateway base URL for an API style (docs/ledger/KOBE-40.md "For downstream tickets"):
 * OpenAI-style `/v1`, Anthropic native `/anthropic` (the SDK appends `/v1/messages`), Gemini
 * `/genai/v1beta` (the SDK appends `/models/<model>:streamGenerateContent`).
 */
export function gatewayBaseUrl(gatewayUrl: string, api: PiModelApi): string {
  const origin = gatewayUrl.replace(/\/+$/, "");
  switch (api) {
    case "openai-completions":
      return `${origin}/v1`;
    case "anthropic-messages":
      return `${origin}/anthropic`;
    case "google-generative-ai":
      return `${origin}/genai/v1beta`;
  }
}
