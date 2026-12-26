import { z } from "zod";
import { gatewayModelSchema } from "./sandbox-wire/frames/model.js";

/**
 * Server-side dictation (KOBE-1070, decided by Chris 2026-12-23; component review
 * docs/reviews/component-usage-2026-12.md recommendation 5). When the Site setting **Dictation**
 * is **Site model** (off by default: browser dictation stays the default), the composer records
 * the member's speech with MediaRecorder and sends it to the server (`POST /v1/dictation`), which
 * forwards it to the model gateway with a server-call token of purpose `dictation` (server-call.ts).
 * That purpose may use only {@link SERVER_CALL_TRANSCRIPTION_PATH}, a server-call-only route: a
 * sandbox's request there is 404 like any unknown path, so no sandbox can reach a transcription
 * model. The gateway turns the body below into Bifrost's OpenAI-compatible multipart request with
 * the member's virtual key; budgets apply as for every server call, and the usage row's kind is
 * `dictation`, priced per minute of audio (`model_catalog.usd_per_audio_minute`).
 *
 * Privacy: the audio passes through memory only. The server and the gateway never write it to a
 * log, a table or object storage, and never log the transcript.
 */
export const SERVER_CALL_TRANSCRIPTION_PATH = "/v1/audio/transcriptions";

/**
 * Container types the composer's MediaRecorder produces (Chrome/Edge/Firefox: WebM with Opus;
 * Safari: MP4 with AAC; Firefox may name Ogg). Parameters (`;codecs=opus`) are dropped before
 * the check. Everything else is refused.
 */
export const DICTATION_AUDIO_TYPES = ["audio/webm", "audio/mp4", "audio/ogg"] as const;
export type DictationAudioType = (typeof DICTATION_AUDIO_TYPES)[number];
export const dictationAudioTypeSchema = z.enum(DICTATION_AUDIO_TYPES);

/** The file name the gateway sends upstream for each type (providers sniff the extension). */
export const DICTATION_AUDIO_EXTENSIONS: Readonly<Record<DictationAudioType, string>> = {
  "audio/webm": "webm",
  "audio/mp4": "mp4",
  "audio/ogg": "ogg",
};

/** Largest recording accepted (4 MiB: two minutes of Opus at 128 kbit/s is about 1.9 MiB). */
export const DICTATION_MAX_AUDIO_BYTES = 4 * 1024 * 1024;
/** Longest recording accepted; the composer stops recording at this length. */
export const DICTATION_MAX_DURATION_MS = 120_000;

/**
 * The shortest duration a recording of `bytes` can have, assuming at most 128 kbit/s (16 bytes a
 * millisecond, the browsers' default for Opus): the floor of the estimate charged when the
 * provider reports no duration, so a member cannot make a call cheaper by claiming a short one.
 */
export function dictationMinDurationMs(bytes: number): number {
  return Math.min(DICTATION_MAX_DURATION_MS, Math.ceil(bytes / 16));
}

/** The duration charged when the provider reports none: the claim, never below the floor. */
export function dictationEstimatedMs(claimedMs: number, bytes: number): number {
  return Math.min(DICTATION_MAX_DURATION_MS, Math.max(claimedMs, dictationMinDurationMs(bytes)));
}

/** The spoken language hint (ISO 639-1, optionally with a region, e.g. `en` or `en-GB`). */
export const dictationLanguageSchema = z.string().regex(/^[a-z]{2,3}(-[A-Za-z]{2,4})?$/);

/**
 * The body a dictation server call sends to the gateway (JSON, not multipart, so the gateway checks
 * it with a strict schema like every other server call): the token's model, the recording as
 * base64, its container type, the recorder's duration claim, and an optional language hint.
 */
export const serverCallTranscriptionRequestSchema = z.strictObject({
  model: gatewayModelSchema,
  audio_base64: z
    .string()
    .min(4)
    .max(Math.ceil(DICTATION_MAX_AUDIO_BYTES / 3) * 4)
    .regex(/^[A-Za-z0-9+/]+={0,2}$/),
  mime_type: dictationAudioTypeSchema,
  duration_ms: z.number().int().min(1).max(DICTATION_MAX_DURATION_MS),
  language: dictationLanguageSchema.optional(),
});
export type ServerCallTranscriptionRequest = z.infer<typeof serverCallTranscriptionRequestSchema>;

/** Longest transcript read back (two minutes of speech is far shorter). */
export const DICTATION_MAX_TEXT_CHARS = 20_000;

/** What the server reads back from the gateway (OpenAI's `json` response format). */
export const transcriptionResponseSchema = z.object({
  text: z.string().max(DICTATION_MAX_TEXT_CHARS),
});

/** The Site setting: where composer dictation is transcribed. */
export const DICTATION_PROVIDERS = ["browser", "site_model"] as const;
export type DictationProvider = (typeof DICTATION_PROVIDERS)[number];
export const dictationProviderSchema = z.enum(DICTATION_PROVIDERS);

/**
 * `GET /v1/dictation` (any member of the active Workspace): how the composer dictates here.
 * `site_model` only when the Site chose it and its transcription model is still in the catalog;
 * otherwise `browser`. `model_label` names the model for the composer's indicator.
 */
export const dictationModeSchema = z.strictObject({
  provider: dictationProviderSchema,
  model_label: z.string().nullable(),
  max_duration_ms: z.number().int().positive(),
  max_bytes: z.number().int().positive(),
});
export type DictationMode = z.infer<typeof dictationModeSchema>;

/** `POST /v1/dictation` answers the transcript (never stored by Kaiju). */
export const dictationResultSchema = z.strictObject({ text: z.string() });
export type DictationResult = z.infer<typeof dictationResultSchema>;
