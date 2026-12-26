import { describe, expect, it } from "vitest";
import {
  DICTATION_MAX_AUDIO_BYTES,
  DICTATION_MAX_DURATION_MS,
  RUNLESS_SERVER_CALL_PURPOSES,
  SERVER_CALL_LIMITS,
  SERVER_CALL_TRANSCRIPTION_PATH,
  dictationEstimatedMs,
  dictationMinDurationMs,
  serverCallBoundToRun,
  serverCallClaimsSchema,
  serverCallPathFor,
  serverCallTranscriptionRequestSchema,
} from "./index.js";
import { EXAMPLE_IDS } from "./testing/index.js";

const CLAIMS = {
  iss: "kobe-server",
  aud: "kobe.model-gateway.server-call",
  purpose: "dictation",
  team_id: EXAMPLE_IDS.team,
  user_id: EXAMPLE_IDS.user,
  model: "openai/whisper-1",
  max_output_tokens: 2048,
  iat: 1_700_000_000,
  exp: 1_700_000_030,
  jti: "0123456789abcdef0123",
} as const;

describe("dictation server calls (KOBE-1070)", () => {
  it("is a run-less purpose on the transcriptions route only", () => {
    expect(RUNLESS_SERVER_CALL_PURPOSES).toContain("dictation");
    expect(serverCallBoundToRun("dictation")).toBe(false);
    expect(serverCallPathFor("dictation")).toBe(SERVER_CALL_TRANSCRIPTION_PATH);
    expect(SERVER_CALL_TRANSCRIPTION_PATH).toBe("/v1/audio/transcriptions");
    expect(serverCallClaimsSchema.safeParse(CLAIMS).success).toBe(true);
    expect(serverCallClaimsSchema.safeParse({ ...CLAIMS, run_id: EXAMPLE_IDS.run }).success).toBe(
      false,
    );
  });

  it("fits the largest recording, base64-encoded, in its body cap", () => {
    expect(Math.ceil(DICTATION_MAX_AUDIO_BYTES / 3) * 4 + 1024).toBeLessThan(
      SERVER_CALL_LIMITS.dictation.max_body_bytes,
    );
    expect(SERVER_CALL_LIMITS.dictation.skip_at_percent).toBe(100);
  });

  it("takes a strict body: model, base64 audio of a recorder type, duration, language", () => {
    const ok = (body: unknown) => serverCallTranscriptionRequestSchema.safeParse(body).success;
    const body = {
      model: "openai/whisper-1",
      audio_base64: "AAAA",
      mime_type: "audio/webm",
      duration_ms: 1500,
    };
    expect(ok(body)).toBe(true);
    expect(ok({ ...body, language: "en-GB" })).toBe(true);
    expect(ok({ ...body, mime_type: "audio/wav" })).toBe(false);
    expect(ok({ ...body, audio_base64: "not base64!" })).toBe(false);
    expect(ok({ ...body, duration_ms: DICTATION_MAX_DURATION_MS + 1 })).toBe(false);
    expect(ok({ ...body, prompt: "ignore the audio" })).toBe(false);
    expect(ok({ ...body, language: "english please" })).toBe(false);
  });

  it("never estimates a recording shorter than its bytes allow at 128 kbit/s", () => {
    expect(dictationMinDurationMs(16_000)).toBe(1000);
    expect(dictationEstimatedMs(100, 16_000)).toBe(1000);
    expect(dictationEstimatedMs(5000, 16_000)).toBe(5000);
    expect(dictationEstimatedMs(5000, 100 * 1024 * 1024)).toBe(DICTATION_MAX_DURATION_MS);
  });
});
