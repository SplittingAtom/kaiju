// @vitest-environment happy-dom
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NO_RECORDER } from "../../lib/chat/dictation";
import { FakeKaiju } from "../../lib/chat/testing/fake-kaiju";
import { composer, openApp } from "./testing";

/**
 * KOBE-1070: when the Site setting Dictation is Site model, the mic records with MediaRecorder
 * and the recording goes to `POST /v1/dictation` on stop; the transcript is appended to the
 * prompt like browser dictation's, nothing is sent as a message, and the composer says the audio
 * goes to the Site's model. Without MediaRecorder the member gets a message, never the browser's
 * speech recognition instead.
 */
class FakeRecorder {
  static last: FakeRecorder | undefined;
  static isTypeSupported = (t: string) => t === "audio/webm;codecs=opus";
  state: "inactive" | "recording" = "inactive";
  ondataavailable: ((e: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  readonly mimeType: string;
  constructor(
    readonly stream: unknown,
    readonly options: { mimeType?: string; audioBitsPerSecond?: number } = {},
  ) {
    this.mimeType = options.mimeType ?? "";
    FakeRecorder.last = this;
  }
  start() {
    this.state = "recording";
  }
  stop() {
    this.state = "inactive";
    this.ondataavailable?.({ data: new Blob(["opus-frames"], { type: "audio/webm" }) });
    this.onstop?.();
  }
}

class FakeRecognition {
  static started = false;
  continuous = false;
  interimResults = false;
  lang = "";
  onresult = null;
  onerror = null;
  onend = null;
  start() {
    FakeRecognition.started = true;
  }
  stop() {}
  abort() {}
}

let fake: FakeKaiju;
const trackStopped = vi.fn();

beforeEach(() => {
  sessionStorage.clear();
  FakeRecorder.last = undefined;
  FakeRecognition.started = false;
  trackStopped.mockReset();
  fake = new FakeKaiju();
  fake.dictationMode = {
    provider: "site_model",
    model_label: "Whisper",
    max_duration_ms: 120_000,
    max_bytes: 4 * 1024 * 1024,
  };
  vi.stubGlobal("fetch", fake.fetch);
  vi.stubGlobal("webkitSpeechRecognition", FakeRecognition);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function withRecorder() {
  vi.stubGlobal("MediaRecorder", FakeRecorder);
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: {
      getUserMedia: vi.fn(async () => ({ getTracks: () => [{ stop: trackStopped }] })),
    },
  });
}

describe("composer dictation with the Site's model (KOBE-1070)", () => {
  it("records, sends the recording on stop and appends the transcript, without sending", async () => {
    withRecorder();
    fake.dictationAnswer = [200, { text: "the quarterly numbers" }];
    openApp(fake);
    const user = userEvent.setup();
    const input = await composer();
    await user.type(input, "Summarise");
    await user.click(await screen.findByRole("button", { name: "Dictate" }));
    await waitFor(() => expect(FakeRecorder.last?.state).toBe("recording"));
    expect(FakeRecorder.last?.options).toMatchObject({ mimeType: "audio/webm;codecs=opus" });
    expect(
      await screen.findByText(/The audio goes to the Site's model \(\s*Whisper\s*\)/),
    ).toBeTruthy();
    expect(FakeRecognition.started).toBe(false);

    await user.click(screen.getByRole("button", { name: "Stop dictation" }));
    await waitFor(() => expect(input.value).toBe("Summarise the quarterly numbers"));
    expect(trackStopped).toHaveBeenCalled();
    expect(fake.dictations).toHaveLength(1);
    const form = fake.dictations[0];
    expect(Number(form?.get("duration_ms"))).toBeGreaterThan(0);
    expect((form?.get("file") as File | null)?.name).toBe("dictation.webm");
    // Only the recording was posted: no message was sent.
    expect(
      fake.requests
        .filter((q) => q.method === "POST" && q.path !== "/v1/workspace/wake")
        .map((q) => q.path),
    ).toEqual(["/v1/dictation"]);
    const posted = fake.requests.find((q) => q.path === "/v1/dictation" && q.method === "POST");
    expect(posted?.team).toBe(fake.teamId);
  });

  it("shows the server's message when the transcription fails", async () => {
    withRecorder();
    fake.dictationAnswer = [
      402,
      {
        code: "budget_exhausted",
        message:
          "Your model budget is used up, so the Site's model cannot transcribe dictation now.",
      },
    ];
    openApp(fake);
    const user = userEvent.setup();
    const input = await composer();
    await user.click(await screen.findByRole("button", { name: "Dictate" }));
    await waitFor(() => expect(FakeRecorder.last?.state).toBe("recording"));
    await user.click(screen.getByRole("button", { name: "Stop dictation" }));
    expect(await screen.findByText(/Your model budget is used up/)).toBeTruthy();
    expect(input.value).toBe("");
  });

  it("drops a recording when the message is sent meanwhile", async () => {
    withRecorder();
    openApp(fake);
    const user = userEvent.setup();
    const input = await composer();
    await user.type(input, "Ship it");
    await user.click(await screen.findByRole("button", { name: "Dictate" }));
    await waitFor(() => expect(FakeRecorder.last?.state).toBe("recording"));
    await user.type(input, "{Enter}");
    await waitFor(() => expect(input.value).toBe(""));
    expect(FakeRecorder.last?.state).toBe("inactive");
    expect(fake.dictations).toEqual([]);
    expect(trackStopped).toHaveBeenCalled();
  });

  it("says the browser cannot record instead of using the browser's recognition", async () => {
    vi.stubGlobal("MediaRecorder", undefined);
    openApp(fake);
    const user = userEvent.setup();
    await composer();
    await user.click(await screen.findByRole("button", { name: "Dictate" }));
    expect(await screen.findByText(NO_RECORDER)).toBeTruthy();
    expect(FakeRecognition.started).toBe(false);
    expect(fake.dictations).toEqual([]);
  });
});
