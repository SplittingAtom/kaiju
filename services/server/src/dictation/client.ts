import {
  SERVER_CALL_LIMITS,
  SERVER_CALL_TOKEN_HEADER,
  SERVER_CALL_TRANSCRIPTION_PATH,
  serverCallTranscriptionRequestSchema,
  transcriptionResponseSchema,
  withLegacyHeaderNames,
  type DictationAudioType,
} from "@kaiju/protocol";
import type { SessionSigningKey } from "@kaiju/session-token";
import { SpanKind, idAttributes, injectTraceHeaders, withSpan } from "@kaiju/telemetry";
import { readCapped } from "../http/read-capped.js";
import { ServerCallError, mintToken, parseJson, refusalCode } from "../models/gateway-client.js";

/**
 * Composer dictation's transcription calls (KOBE-1070) through the model gateway: one
 * `POST /v1/audio/transcriptions` per recording with a `dictation` server-call token minted right
 * before it (TTL 30 s, bound to the team, member and the Site's transcription model). The body is
 * the contract's JSON (the audio as base64); the gateway turns it into Bifrost's multipart request
 * with the member's virtual key. Nothing else is sent: no session token, run token or provider
 * key. Non-streaming, no retries, no redirects; the caller's signal bounds the call. The audio
 * and the transcript are never logged or kept: failures carry a short code only.
 */

/** Largest reply read: the transcript of two minutes of speech is far smaller. */
const MAX_REPLY_BYTES = 256 * 1024;

export interface TranscribeInput {
  readonly teamId: string;
  /** The member who dictates: their budget pays and their virtual key is used. */
  readonly userId: string;
  /** `<gateway provider>/<model>`: the Site's transcription model. */
  readonly model: string;
  readonly audio: Buffer;
  readonly mimeType: DictationAudioType;
  readonly durationMs: number;
  readonly language?: string;
  readonly signal: AbortSignal;
}

export interface TranscriptionClient {
  /** The transcript; throws {@link ServerCallError}. */
  transcribe(input: TranscribeInput): Promise<string>;
}

export interface TranscriptionClientOptions {
  readonly url: string;
  readonly key: SessionSigningKey;
  readonly fetch?: typeof fetch;
  readonly now?: () => Date;
}

export function createTranscriptionClient(
  options: TranscriptionClientOptions,
): TranscriptionClient {
  const doFetch = options.fetch ?? fetch;
  const now = options.now ?? (() => new Date());
  const endpoint = new URL(SERVER_CALL_TRANSCRIPTION_PATH, options.url).toString();
  return {
    transcribe(input) {
      return withSpan(
        "server_call.dictation",
        {
          kind: SpanKind.CLIENT,
          attributes: {
            ...idAttributes({ teamId: input.teamId, userId: input.userId }),
            "kaiju.usage_kind": "dictation",
          },
        },
        async () => {
          const body = JSON.stringify(
            serverCallTranscriptionRequestSchema.parse({
              model: input.model,
              audio_base64: input.audio.toString("base64"),
              mime_type: input.mimeType,
              duration_ms: input.durationMs,
              ...(input.language === undefined ? {} : { language: input.language }),
            }),
          );
          const token = mintToken(
            options.key,
            {
              purpose: "dictation",
              teamId: input.teamId,
              userId: input.userId,
              model: input.model,
              reasoning: false,
            },
            now(),
          );
          const headers = injectTraceHeaders(
            withLegacyHeaderNames({
              "content-type": "application/json",
              [SERVER_CALL_TOKEN_HEADER]: token,
            }),
          );
          let res: Response;
          try {
            res = await doFetch(endpoint, {
              method: "POST",
              headers,
              body,
              signal: input.signal,
              redirect: "manual",
            });
          } catch (err) {
            throw new ServerCallError(input.signal.aborted ? "timeout" : "unreachable", undefined, {
              cause: err,
            });
          }
          let text: string | undefined;
          try {
            text = await readCapped(res, MAX_REPLY_BYTES);
          } catch {
            throw new ServerCallError(input.signal.aborted ? "timeout" : "unreadable", res.status);
          }
          const json = parseJson(text);
          if (!res.ok) throw new ServerCallError(refusalCode(json, res.status), res.status);
          const parsed = transcriptionResponseSchema.safeParse(json);
          if (!parsed.success) throw new ServerCallError("bad_reply", res.status);
          return parsed.data.text.trim();
        },
      );
    },
  };
}

/** The whole call's deadline (the purpose's timeout). */
export const DICTATION_TIMEOUT_MS = SERVER_CALL_LIMITS.dictation.timeout_ms;
