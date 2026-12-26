import { Readable } from "node:stream";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import { Hono, type Context } from "hono";
import { z } from "zod";
import {
  DICTATION_AUDIO_TYPES,
  DICTATION_MAX_AUDIO_BYTES,
  DICTATION_MAX_DURATION_MS,
  dictationLanguageSchema,
  type DictationAudioType,
  type DictationMode,
} from "@kaiju/protocol";
import { requireTeam, requireTeamPermission, type TeamVariables } from "../authz/middleware.js";
import type { ServerDeps } from "../deps.js";
import { DICTATION_TIMEOUT_MS } from "../dictation/client.js";
import { activeDictationModel } from "../dictation/settings.js";
import { readCappedStream } from "../http/read-capped.js";
import { logger } from "../logger.js";
import { ServerCallError } from "../models/gateway-client.js";
import { hitRateLimit } from "../rate-limit.js";
import { openUpload } from "../uploads/parse.js";

/** Recordings per member per minute (a member dictates a sentence or two at a time). */
export const DICTATION_RATE = { windowMs: 60_000, max: 20 } as const;
/** Bytes a multipart body may carry besides the recording (the boundary, headers, fields). */
const MULTIPART_OVERHEAD = 16 * 1024;

/** The text fields sent before the file: the recorder's duration and the browser's language. */
const fieldsSchema = z.strictObject({
  duration_ms: z
    .string()
    .regex(/^[1-9][0-9]{0,6}$/)
    .refine((v) => Number(v) <= DICTATION_MAX_DURATION_MS),
  language: dictationLanguageSchema.optional(),
});

type Status = 400 | 402 | 403 | 409 | 411 | 413 | 415 | 429 | 502 | 503 | 504;

/** What a failed transcription tells the member (the gateway's code decides which). */
function failureOf(err: ServerCallError): readonly [Status, string, string] {
  const code = err.code;
  if (code.startsWith("budget_")) {
    return [
      402,
      "budget_exhausted",
      "Your model budget is used up, so the Site's model cannot transcribe dictation now. Type your message, or ask an admin.",
    ];
  }
  if (err.status === 429 || code === "rate_limited") {
    return [429, "rate_limited", "Too many dictations at once. Wait a moment and try again."];
  }
  if (code === "timeout") {
    return [504, "transcription_timeout", "Transcription took too long. Try a shorter recording."];
  }
  if (code === "model_not_enabled" || err.status === 401 || err.status === 403) {
    return [
      503,
      "dictation_unavailable",
      "Dictation through the Site's model is not available to you right now. Ask a Site admin.",
    ];
  }
  if (err.status === 400) {
    return [400, "audio_refused", "The Site's model could not read that recording. Try again."];
  }
  return [
    502,
    "transcription_failed",
    "The Site's transcription model did not answer. Try again, or type your message.",
  ];
}

const fail = (c: Context, status: Status, code: string, message: string) =>
  c.json({ code, message }, status);

/** The container type without its parameters (`audio/webm;codecs=opus` → `audio/webm`). */
function audioType(declared: string): DictationAudioType | undefined {
  const base = declared.split(";")[0]?.trim().toLowerCase() ?? "";
  return (DICTATION_AUDIO_TYPES as readonly string[]).includes(base)
    ? (base as DictationAudioType)
    : undefined;
}

/**
 * Composer dictation (KOBE-1070). `GET /v1/dictation`: how the composer dictates in the active
 * Workspace (any member). `POST /v1/dictation`: one recording (multipart: `duration_ms`, an
 * optional `language`, then the file) transcribed by the Site's transcription model on the
 * member's budget (`team.chat`), only while the Site setting Dictation is Site model. The audio
 * is read into memory, sent once through the model gateway and dropped: never stored, logged or
 * traced; the transcript is returned and not kept either.
 */
export function dictationRoutes(deps: ServerDeps): Hono<{ Variables: TeamVariables }> {
  const app = new Hono<{ Variables: TeamVariables }>();
  const db = deps.database.db;
  app.use(requireTeam(deps));

  app.get("/", requireTeamPermission("team.read"), async (c) => {
    const model = deps.dictation ? await activeDictationModel(db) : undefined;
    const mode: DictationMode = {
      provider: model ? "site_model" : "browser",
      model_label: model?.label ?? null,
      max_duration_ms: DICTATION_MAX_DURATION_MS,
      max_bytes: DICTATION_MAX_AUDIO_BYTES,
    };
    return c.json(mode);
  });

  app.post("/", requireTeamPermission("team.chat"), async (c) => {
    const client = deps.dictation;
    const model = client ? await activeDictationModel(db) : undefined;
    if (!client || !model) {
      return fail(
        c,
        409,
        "dictation_in_browser",
        "Dictation on this Site uses your browser's speech recognition.",
      );
    }
    if (!c.req.header("content-type")?.toLowerCase().startsWith("multipart/form-data")) {
      return fail(c, 415, "invalid_request", "Send multipart/form-data with one recording.");
    }
    // Refused before a byte of the body is read.
    const length = Number(c.req.header("content-length") ?? "NaN");
    if (!Number.isSafeInteger(length) || length < 0) {
      return fail(c, 411, "invalid_request", "Content-Length is required.");
    }
    const tooLarge = () =>
      fail(
        c,
        413,
        "recording_too_large",
        `Recordings over ${DICTATION_MAX_AUDIO_BYTES / (1024 * 1024)} MiB are not accepted. Dictate in shorter parts.`,
      );
    if (length > DICTATION_MAX_AUDIO_BYTES + MULTIPART_OVERHEAD) return tooLarge();
    const team = c.get("team").id;
    const user = c.get("user").id;
    if (!(await hitRateLimit(db, `dictation:${team}:${user}`, DICTATION_RATE))) {
      return fail(c, 429, "rate_limited", "Too many dictations. Wait a minute and try again.");
    }
    const raw = c.req.raw.body;
    if (!raw) return fail(c, 400, "invalid_request", "Malformed upload.");
    const opened = await openUpload(
      c.req.header("content-type"),
      Readable.fromWeb(raw as WebReadableStream<Uint8Array>),
      fieldsSchema,
    );
    if (!opened.ok) return fail(c, 400, "invalid_request", opened.reason);
    const mimeType = audioType(opened.upload.declaredMime);
    if (!mimeType) {
      opened.upload.file.resume();
      return fail(c, 415, "unsupported_audio", "Record as WebM, Ogg or MP4 audio.");
    }
    const audio = await readCappedStream(opened.upload.file, DICTATION_MAX_AUDIO_BYTES);
    if (audio === undefined) return tooLarge();
    const finished = await opened.upload.finished.catch(() => null);
    if (finished === null) {
      return fail(c, 400, "invalid_request", "The multipart body is malformed.");
    }
    if (finished.extra) return fail(c, 400, "invalid_request", "Send exactly one recording.");
    if (audio.length === 0) return fail(c, 400, "invalid_request", "The recording is empty.");
    const { duration_ms, language } = opened.upload.fields;
    try {
      const text = await client.transcribe({
        teamId: team,
        userId: user,
        model: model.gatewayModel,
        audio,
        mimeType,
        durationMs: Number(duration_ms),
        ...(language === undefined ? {} : { language }),
        signal: AbortSignal.timeout(DICTATION_TIMEOUT_MS),
      });
      return c.json({ text });
    } catch (err) {
      if (!(err instanceof ServerCallError)) throw err;
      // The code and status only: never the audio or any text.
      logger.warn({ teamId: team, code: err.code, status: err.status }, "dictation failed");
      const [status, code, message] = failureOf(err);
      return fail(c, status, code, message);
    }
  });

  return app;
}
