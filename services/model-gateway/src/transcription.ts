import { randomBytes } from "node:crypto";
import {
  DICTATION_AUDIO_EXTENSIONS,
  DICTATION_MAX_AUDIO_BYTES,
  DICTATION_MAX_DURATION_MS,
  dictationEstimatedMs,
  serverCallTranscriptionRequestSchema,
  type ServerCallClaims,
} from "@kaiju/protocol";
import { normalizeOpenAi, obj } from "./usage/normalize.js";
import type { UsageReading } from "./usage/meter.js";

/**
 * Dictation server calls (KOBE-1070; contract `@kaiju/protocol` server-call-transcription.ts).
 * The server sends a strict JSON body (the token's model, the recording as base64, its type and
 * duration claim, a language hint); the gateway checks it and forwards Bifrost the OpenAI
 * multipart request `POST /v1/audio/transcriptions` with exactly those fields and
 * `response_format=json`. The audio is held in memory for the one call only: never logged,
 * stored or traced (the request body is not captured as span content for this route).
 */

/** What the gateway charges a transcription call by, before and after the answer. */
export interface TranscriptionCall {
  /** The duration charged when the provider reports none (`dictationEstimatedMs`). */
  readonly estimateMs: number;
  /** Tokens assumed for the reservation and an unreported answer: audio seconds × 25. */
  readonly inputEstimate: number;
}

/** Generous audio tokens a second (OpenAI's audio models bill about 10). */
const AUDIO_TOKENS_PER_SECOND = 25;

export type PreparedTranscription =
  | {
      readonly ok: true;
      readonly forwardBody: Buffer;
      readonly contentType: string;
      readonly call: TranscriptionCall;
    }
  | { readonly ok: false; readonly status: 400; readonly code: string; readonly message: string };

const refuse = (message: string): PreparedTranscription => ({
  ok: false,
  status: 400,
  code: "server_call_body_refused",
  message,
});

/** The JSON body against the contract and the token, as Bifrost's multipart request. */
export function prepareTranscription(
  body: Buffer,
  claims: ServerCallClaims,
): PreparedTranscription {
  let json: unknown;
  try {
    json = JSON.parse(body.toString("utf8"));
  } catch {
    return refuse("The body must be JSON.");
  }
  const parsed = serverCallTranscriptionRequestSchema.safeParse(json);
  if (!parsed.success) {
    return refuse(
      "A dictation server call sends only its model, the audio (base64), its type, its duration and a language.",
    );
  }
  const req = parsed.data;
  if (req.model !== claims.model) return refuse("The model is not the token's.");
  const audio = Buffer.from(req.audio_base64, "base64");
  if (audio.length === 0 || audio.length > DICTATION_MAX_AUDIO_BYTES) {
    return refuse(`The recording must be 1 byte to ${DICTATION_MAX_AUDIO_BYTES} bytes.`);
  }
  const boundary = `kaiju-${randomBytes(12).toString("hex")}`;
  const field = (name: string, value: string) =>
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
    );
  const ext = DICTATION_AUDIO_EXTENSIONS[req.mime_type];
  const forwardBody = Buffer.concat([
    field("model", req.model),
    field("response_format", "json"),
    ...(req.language === undefined ? [] : [field("language", req.language.slice(0, 2))]),
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="dictation.${ext}"\r\nContent-Type: ${req.mime_type}\r\n\r\n`,
    ),
    audio,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  const estimateMs = dictationEstimatedMs(req.duration_ms, audio.length);
  return {
    ok: true,
    forwardBody,
    contentType: `multipart/form-data; boundary=${boundary}`,
    call: {
      estimateMs,
      inputEstimate: Math.ceil((DICTATION_MAX_DURATION_MS / 1000) * AUDIO_TOKENS_PER_SECOND),
    },
  };
}

const num = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined;

/** Longest answer read for its usage (the transcript of two minutes is far smaller). */
export const TRANSCRIPTION_REPLY_MAX_BYTES = 256 * 1024;

/**
 * The usage of a transcription answer: the audio the provider reported (`usage.seconds` of a
 * duration-billed model, or a top-level `duration`), else the estimate; tokens when the provider
 * bills tokens (`usage.input_tokens`, `usage.output_tokens`), else 0 input and the transcript's
 * length / 4 as output. Reported only when the answer completed and named its audio or tokens.
 */
export function transcriptionReading(
  reply: Buffer | undefined,
  complete: boolean,
  call: TranscriptionCall,
): UsageReading & { readonly audioMs: number } {
  let value: Record<string, unknown> | undefined;
  if (reply !== undefined) {
    try {
      value = obj(JSON.parse(reply.toString("utf8")));
    } catch {
      value = undefined;
    }
  }
  const usage = obj(value?.usage);
  const seconds = num(usage?.seconds) ?? num(value?.duration);
  const tokens = usage?.type === "duration" ? undefined : normalizeOpenAi(usage);
  const text = typeof value?.text === "string" ? value.text : "";
  const reported = complete && (seconds !== undefined || tokens?.output !== undefined);
  const audioMs =
    complete && seconds !== undefined
      ? Math.min(Math.ceil(seconds * 1000), DICTATION_MAX_DURATION_MS * 2)
      : call.estimateMs;
  return {
    source: reported ? "reported" : "estimated",
    counts: {
      input: tokens?.input ?? (reported ? 0 : call.inputEstimate),
      output: tokens?.output ?? Math.ceil(text.length / 4),
      cacheRead: tokens?.cacheRead ?? 0,
      cacheWrite: 0,
    },
    audioMs,
  };
}
