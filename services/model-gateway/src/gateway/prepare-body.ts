import type { IncomingMessage } from "node:http";
import {
  currentModelId,
  SERVER_CALL_EMBEDDINGS_PATH,
  type ServerCallClaims,
  type ThinkingLevel,
} from "@kaiju/protocol";
import { topLevelModel, withStreamUsage, type BodyApi, type BodyModel } from "../body-model.js";
import type { Resolution } from "../principals.js";
import type { Route } from "../routes.js";
import { checkServerCallBody } from "../server-call.js";
import { applyThinking, callThinkingLevel } from "../thinking.js";
import { chargedOutput } from "../usage/charge.js";
import { prepareTranscription, type TranscriptionCall } from "../transcription.js";
import type { GatewayOptions } from "./options.js";

export type PreparedBody =
  | {
      readonly ok: true;
      /** What goes to Bifrost (thinking applied, stream usage asked for). */
      readonly forwardBody: Buffer;
      readonly model: string | undefined;
      readonly outputAllowance: number;
      readonly embeddings: boolean;
      readonly thinkingLevel: ThinkingLevel | undefined;
      /** A dictation call (KOBE-1070): the multipart body's type and what it is charged by. */
      readonly transcription?: TranscriptionCall & { readonly contentType: string };
    }
  | {
      readonly ok: false;
      readonly status: number;
      readonly code: string;
      readonly message: string;
    };

const refuse = (status: number, code: string, message: string): PreparedBody => ({
  ok: false,
  status,
  code,
  message,
});

/** The API a sandbox POST route speaks (its count-only form included). */
const bodyApi = (route: Route): BodyApi =>
  route.kind === "gemini"
    ? "gemini"
    : route.kind === "anthropic"
      ? "messages"
      : route.path === "/v1/responses"
        ? "responses"
        : "chat";

/**
 * KOBE-1179: a sandbox request may use only the client's own tools, asks for text, holds its
 * whole input, and leaves the reasoning effort to the gateway (docs/design/bifrost-request-rewrite.md section 3).
 */
function unsupportedFeature(scanned: Extract<BodyModel, { ok: true }>): PreparedBody | undefined {
  if (scanned.providerTools) {
    return refuse(
      400,
      "provider_tools_not_supported",
      "The model gateway accepts only tools the client runs itself (function and custom tools), " +
        "not tools the model's provider runs, such as web search, code execution or MCP servers.",
    );
  }
  if (scanned.cachedContent) {
    return refuse(
      400,
      "cached_content_not_supported",
      "Cached content is not supported through the model gateway: send the content and tools in " +
        "the request.",
    );
  }
  if (scanned.storedReference) {
    return refuse(
      400,
      "stored_reference_not_supported",
      "Stored prompts, conversations, responses and items are not supported through the model " +
        "gateway: send the whole conversation in the request.",
    );
  }
  if (scanned.remoteInput) {
    return refuse(
      400,
      "remote_input_not_supported",
      "Images and files by URL are not supported through the model gateway: send the content " +
        "inline (a data: URL or base64).",
    );
  }
  if (scanned.audioOutput) {
    return refuse(
      400,
      "audio_output_not_supported",
      "Audio output is not supported through the model gateway: it accepts text output only.",
    );
  }
  if (scanned.audioInput) {
    return refuse(
      400,
      "audio_input_not_supported",
      "Inline audio is not supported on the Gemini route of the model gateway.",
    );
  }
  if (scanned.reasoningUpdate) {
    return refuse(
      400,
      "reasoning_update_not_supported",
      "A message or input item cannot change the reasoning effort; the model gateway sets it for " +
        "the whole request.",
    );
  }
  // KOBE-1181: a call is reserved, recorded and budgeted at the standard tier's prices.
  if (scanned.otherTier) {
    return refuse(
      400,
      "service_tier_not_supported",
      "The model gateway uses the provider's standard service only: leave out service_tier, " +
        "speed and inference_geo.",
    );
  }
  // KOBE-1185: the catalog has one cache write price, the shortest lifetime's.
  if (scanned.longCache) {
    return refuse(
      400,
      "cache_lifetime_not_supported",
      "The model gateway supports the provider's shortest prompt cache lifetime only: leave out " +
        "ttl in cache_control, prompt_cache_options and prompt_cache_breakpoint.",
    );
  }
  return undefined;
}

/**
 * The body's model and output allowance, checked against the call's contract: a server call's
 * shape, token model and cap (KOBE-234), or a sandbox POST's top-level model, its refused
 * features and the thinking level the server decided (KOBE-260).
 */
export async function prepareBody(
  options: Pick<GatewayOptions, "runThinking">,
  req: IncomingMessage,
  route: Route,
  serverCall: ServerCallClaims | undefined,
  resolution: Extract<Resolution, { ok: true }>,
  teamId: string,
  runId: string | undefined,
  body: Buffer,
): Promise<PreparedBody> {
  let forwardBody = body;
  let model = route.pathModel;
  let thinkingLevel: ThinkingLevel | undefined;
  // Count-only endpoints generate nothing (KOBE-43 review): no output allowance.
  const countOnly = route.path.endsWith("/count_tokens") || route.path.endsWith(":countTokens");
  let outputAllowance = chargedOutput(undefined, 1, countOnly);
  const embeddings = route.path === SERVER_CALL_EMBEDDINGS_PATH;
  if (serverCall?.purpose === "dictation") {
    // KOBE-1070: the strict JSON body, forwarded as Bifrost's multipart transcription request.
    const prepared = prepareTranscription(body, serverCall);
    if (!prepared.ok) return refuse(prepared.status, prepared.code, prepared.message);
    return {
      ok: true,
      forwardBody: prepared.forwardBody,
      model: currentModelId(serverCall.model),
      outputAllowance: serverCall.max_output_tokens,
      embeddings: false,
      thinkingLevel: undefined,
      transcription: { ...prepared.call, contentType: prepared.contentType },
    };
  }
  if (serverCall) {
    // The contract's shape, the token's model and cap (no tools, no streaming).
    const current = currentModelId(serverCall.model);
    const checked = checkServerCallBody(
      body,
      serverCall,
      resolution.reasoningModels.has(current),
      resolution.outputCaps.get(current),
    );
    if (!checked.ok) return refuse(checked.status, checked.code, checked.message);
    model = current;
    outputAllowance = chargedOutput(checked.maxOutputTokens, 1, embeddings);
  } else if (req.method === "POST") {
    const scanned = topLevelModel(body, bodyApi(route));
    if (!scanned.ok) {
      return refuse(
        400,
        "invalid_request",
        "The body must be a JSON object with one string model.",
      );
    }
    if (!route.pathModel) model = scanned.model;
    // KOBE-828: a pre-rename id (`kobe-local/<model>`, from a pod or sandbox of the previous
    // release during the upgrade) is checked, priced and recorded as the model it names now; the
    // body goes to Bifrost as sent, where the sync keeps the old provider name for one release.
    if (model !== undefined) model = currentModelId(model);
    outputAllowance = chargedOutput(scanned.maxOutputTokens, scanned.choices, countOnly);
    // KOBE-43: deferred (background) Responses are billed after the call ends, out of the
    // ledger's sight: refused.
    if (scanned.background) {
      return refuse(
        400,
        "background_not_supported",
        "Background responses are not supported through the model gateway.",
      );
    }
    // KOBE-260 review S5: Bifrost's `fallbacks` would reach other models past every
    // per-model check (enablement, thinking): never from a sandbox.
    if (scanned.fallbacks) {
      return refuse(
        400,
        "fallbacks_not_supported",
        "Model fallbacks are not accepted through the model gateway; the run's model is fixed.",
      );
    }
    // KOBE-1178: the sandbox model routes answer with text. Bifrost serves an Imagen model on the
    // Gemini route as image generation whatever the body says (its name match, in any case).
    if (scanned.imageOutput || /imagen/i.test(route.pathModel ?? "")) {
      return refuse(
        400,
        "image_output_not_supported",
        "Image output is not supported through the model gateway: it accepts text output only. " +
          "Images as input are accepted.",
      );
    }
    const unsupported = unsupportedFeature(scanned);
    if (unsupported !== undefined) return unsupported;
    // KOBE-260: the thinking level the server decided, in the model's control's form.
    const policy = model === undefined ? undefined : resolution.thinking.get(model);
    if (policy !== undefined) {
      const runLevel = runId === undefined ? undefined : await options.runThinking?.(teamId, runId);
      const level = callThinkingLevel(policy, runLevel ?? undefined, {
        eval: resolution.eval,
      });
      const rewritten = applyThinking(body, route, policy, level);
      if (!rewritten.ok) return refuse(rewritten.status, rewritten.code, rewritten.message);
      forwardBody = rewritten.body;
      thinkingLevel = rewritten.level;
      // Review S7: a written thinking budget is output the reservation must hold.
      if (rewritten.budgetTokens !== undefined && !countOnly) {
        outputAllowance = Math.max(
          outputAllowance,
          chargedOutput(rewritten.budgetTokens, scanned.choices, false),
        );
      }
    }
    // KOBE-43: a streaming Chat Completions call always asks for its usage report.
    if (scanned.stream && route.path === "/v1/chat/completions") {
      forwardBody = withStreamUsage(forwardBody);
    }
  }
  return { ok: true, forwardBody, model, outputAllowance, embeddings, thinkingLevel };
}
