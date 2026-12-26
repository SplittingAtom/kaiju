import { describe, expect, it } from "vitest";
import { prepareTranscription, transcriptionReading } from "./transcription.js";
import type { ServerCallClaims } from "@kaiju/protocol";

const claims = { model: "openai/whisper-1" } as ServerCallClaims;
const call = { estimateMs: 4000, inputEstimate: 3000 };
const json = (v: unknown) => Buffer.from(JSON.stringify(v));

describe("transcription calls (KOBE-1070)", () => {
  it("charges the provider's reported duration, else the estimate", () => {
    const seconds = transcriptionReading(
      json({ text: "hi", usage: { type: "duration", seconds: 1.5 } }),
      true,
      call,
    );
    expect(seconds).toMatchObject({
      source: "reported",
      audioMs: 1500,
      counts: { input: 0, output: 1 },
    });
    const verbose = transcriptionReading(json({ text: "hi", duration: 2 }), true, call);
    expect(verbose.audioMs).toBe(2000);
    const none = transcriptionReading(json({ text: "hello" }), true, call);
    expect(none).toMatchObject({ source: "estimated", audioMs: 4000, counts: { input: 3000 } });
    const cut = transcriptionReading(undefined, false, call);
    expect(cut).toMatchObject({ source: "estimated", audioMs: 4000, counts: { input: 3000 } });
  });

  it("keeps the tokens a token-billed model reports, and the estimated audio", () => {
    const r = transcriptionReading(
      json({ text: "hi", usage: { type: "tokens", input_tokens: 40, output_tokens: 5 } }),
      true,
      call,
    );
    expect(r).toMatchObject({
      source: "reported",
      audioMs: 4000,
      counts: { input: 40, output: 5 },
    });
  });

  it("never charges less audio than the recording's size allows", () => {
    const body = Buffer.from(
      JSON.stringify({
        model: "openai/whisper-1",
        audio_base64: Buffer.alloc(32_000, 1).toString("base64"),
        mime_type: "audio/mp4",
        duration_ms: 10,
      }),
    );
    const prepared = prepareTranscription(body, claims);
    expect(prepared.ok && prepared.call.estimateMs).toBe(2000);
    expect(prepared.ok && prepared.forwardBody.toString()).toContain('filename="dictation.mp4"');
  });
});
