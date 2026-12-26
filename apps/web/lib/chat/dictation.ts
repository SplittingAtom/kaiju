"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { ApiResult } from "../api/client";

/**
 * Composer dictation, two ways (KOBE-1070; the Site setting Dictation chooses):
 *
 * - **Browser** (the default): the browser's speech recognition (Web Speech API). The browser
 *   does the transcription (Chrome and Edge send the audio to their vendor's service), so Kaiju's
 *   server never sees audio. Spoken text appears live.
 * - **Site model**: the mic records with MediaRecorder; on stop the recording goes to Kaiju
 *   (`POST /v1/dictation`), which has the Site's transcription model transcribe it through the
 *   model gateway, on the member's model budget. Kaiju keeps neither the audio nor the text. A
 *   browser without MediaRecorder gets a message, never the browser's recognition instead.
 *
 * Either way spoken text is appended to the prompt as typed when dictation started.
 */
interface RecognitionResultList {
  readonly length: number;
  readonly [index: number]: {
    readonly length: number;
    readonly [alt: number]: { readonly transcript: string };
  };
}

interface Recognition {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((e: { readonly results: RecognitionResultList }) => void) | null;
  onerror: ((e: { readonly error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

type RecognitionCtor = new () => Recognition;

/** `GET /v1/dictation`, camelized: how this Workspace's composer dictates (KOBE-1070). */
export interface DictationModeView {
  readonly provider: "browser" | "site_model";
  readonly modelLabel: string | null;
  readonly maxDurationMs: number;
  readonly maxBytes: number;
}

/** What the hook needs from the chat session for Site model dictation. */
export interface DictationServer {
  /** The mode, or null when it cannot be read (then the browser dictates). */
  mode(): Promise<DictationModeView | null>;
  transcribe(form: FormData, signal?: AbortSignal): Promise<ApiResult<{ readonly text: string }>>;
}

/** Errors worth telling the user about; others (`no-speech`, `aborted`) just end dictation. */
const ERROR_MESSAGES: Readonly<Record<string, string>> = {
  "not-allowed": "Microphone access is blocked. Allow it in your browser to dictate.",
  "service-not-allowed": "Microphone access is blocked. Allow it in your browser to dictate.",
  "audio-capture": "No microphone was found.",
  network: "Speech recognition needs a network connection.",
};

/** Site model dictation in a browser that cannot record audio. */
export const NO_RECORDER =
  "This browser cannot record audio for the Site's transcription model. Use a recent Chrome, Edge, Firefox or Safari, or type your message.";

/** Container types the server accepts, in the order a recorder is asked for them. */
const RECORDER_TYPES = [
  "audio/webm;codecs=opus",
  "audio/webm",
  "audio/mp4",
  "audio/ogg;codecs=opus",
];
/** Opus at 32 kbit/s: speech stays clear and two minutes stay far under the size limit. */
const RECORDER_BITS_PER_SECOND = 32_000;

function recognitionCtor(): RecognitionCtor | undefined {
  if (typeof window === "undefined") return undefined;
  const w = window as unknown as Record<string, RecognitionCtor | undefined>;
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
}

function canRecord(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.MediaRecorder === "function" &&
    typeof navigator !== "undefined" &&
    typeof navigator.mediaDevices?.getUserMedia === "function"
  );
}

function recorderType(): string | undefined {
  const isTypeSupported = window.MediaRecorder.isTypeSupported?.bind(window.MediaRecorder);
  return isTypeSupported ? RECORDER_TYPES.find((t) => isTypeSupported(t)) : undefined;
}

const noSubscribe = () => () => {};

/** Joins the typed prompt and the spoken text with one space. */
export function appendSpoken(typed: string, spoken: string): string {
  const said = spoken.trim();
  if (said === "") return typed;
  if (typed.trim() === "") return said;
  return `${typed.trimEnd()} ${said}`;
}

function transcriptOf(results: RecognitionResultList): string {
  let text = "";
  for (let i = 0; i < results.length; i++) text += results[i]?.[0]?.transcript ?? "";
  return text;
}

export interface Dictation {
  /** False on the server and in browsers that can dictate in neither way. */
  readonly supported: boolean;
  /** Listening (browser) or recording (Site model). */
  readonly listening: boolean;
  /** A recording is with the Site's model (Site model only). */
  readonly transcribing: boolean;
  /** The Site's transcription model when dictation goes to it; null for browser dictation. */
  readonly siteModel: string | null;
  readonly error: string | null;
  /** Starts listening; `typed` is the prompt so far, which spoken text is appended to. */
  readonly start: (typed: string) => void;
  readonly stop: () => void;
  /**
   * Ends dictation because the text is being sent (send, queue, steer): browser dictation stops as
   * `stop` does (its words are already in the prompt); a Site model recording or transcription in
   * progress is dropped, so its text never lands in the composer after the message went.
   */
  readonly cancel: () => void;
}

interface Recording {
  readonly recorder: MediaRecorder;
  readonly stream: MediaStream;
  readonly chunks: Blob[];
  readonly startedAt: number;
  readonly typed: string;
  timer: ReturnType<typeof setTimeout> | undefined;
  cancelled: boolean;
}

/** The server's message for a failed transcription (its own words), else a short fallback. */
function transcriptionError(res: Extract<ApiResult<unknown>, { ok: false }>): string {
  return res.error.message || "The Site's model could not transcribe that. Try again.";
}

export function useDictation(setText: (text: string) => void, server?: DictationServer): Dictation {
  const recognitionSupported = useSyncExternalStore(
    noSubscribe,
    () => recognitionCtor() !== undefined,
    () => false,
  );
  const [mode, setMode] = useState<DictationModeView | null>(null);
  const [listening, setListening] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const active = useRef<Recognition | null>(null);
  const recording = useRef<Recording | null>(null);
  const upload = useRef<AbortController | null>(null);
  const setTextRef = useRef(setText);
  setTextRef.current = setText;

  useEffect(() => {
    if (!server) return;
    let live = true;
    void server.mode().then((m) => {
      if (live) setMode(m);
    });
    return () => {
      live = false;
    };
  }, [server]);

  const siteModel = mode?.provider === "site_model";

  const send = useCallback(
    async (rec: Recording) => {
      if (!server) return;
      const type = rec.recorder.mimeType || rec.chunks[0]?.type || "audio/webm";
      const blob = new Blob(rec.chunks, { type });
      if (blob.size === 0) return;
      if (mode && blob.size > mode.maxBytes) {
        setError("That recording is too long. Dictate in shorter parts.");
        return;
      }
      const form = new FormData();
      const durationMs = Math.max(
        1,
        Math.min(Date.now() - rec.startedAt, mode?.maxDurationMs ?? 120_000),
      );
      form.append("duration_ms", String(Math.round(durationMs)));
      if (
        typeof navigator !== "undefined" &&
        /^[a-z]{2,3}(-[A-Za-z]{2,4})?$/.test(navigator.language)
      ) {
        form.append("language", navigator.language);
      }
      const ext = type.includes("mp4") ? "mp4" : type.includes("ogg") ? "ogg" : "webm";
      form.append("file", new File([blob], `dictation.${ext}`, { type }));
      const controller = new AbortController();
      upload.current = controller;
      setTranscribing(true);
      try {
        const res = await server.transcribe(form, controller.signal);
        if (controller.signal.aborted) return;
        if (res.ok) setTextRef.current(appendSpoken(rec.typed, res.data.text));
        else setError(transcriptionError(res));
      } finally {
        if (upload.current === controller) upload.current = null;
        setTranscribing(false);
      }
    },
    [server, mode],
  );

  const stop = useCallback(() => {
    active.current?.stop();
    const rec = recording.current;
    if (rec && rec.recorder.state !== "inactive") rec.recorder.stop();
  }, []);

  const cancel = useCallback(() => {
    active.current?.stop();
    const rec = recording.current;
    if (rec) {
      rec.cancelled = true;
      if (rec.recorder.state !== "inactive") rec.recorder.stop();
    }
    upload.current?.abort();
  }, []);

  const startRecording = useCallback(
    async (typed: string) => {
      if (recording.current || upload.current) return;
      if (!canRecord()) {
        setError(NO_RECORDER);
        return;
      }
      setError(null);
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      } catch (err) {
        const name = (err as { name?: string } | null)?.name;
        setError(
          name === "NotFoundError"
            ? "No microphone was found."
            : "Microphone access is blocked. Allow it in your browser to dictate.",
        );
        return;
      }
      let recorder: MediaRecorder;
      try {
        const mimeType = recorderType();
        recorder = new MediaRecorder(stream, {
          ...(mimeType ? { mimeType } : {}),
          audioBitsPerSecond: RECORDER_BITS_PER_SECOND,
        });
      } catch (err) {
        console.error("audio recording failed to start", err);
        for (const t of stream.getTracks()) t.stop();
        setError(NO_RECORDER);
        return;
      }
      const rec: Recording = {
        recorder,
        stream,
        chunks: [],
        startedAt: Date.now(),
        typed,
        timer: undefined,
        cancelled: false,
      };
      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) rec.chunks.push(e.data);
      };
      recorder.onstop = () => {
        if (rec.timer !== undefined) clearTimeout(rec.timer);
        for (const t of stream.getTracks()) t.stop();
        if (recording.current === rec) recording.current = null;
        setListening(false);
        if (!rec.cancelled) void send(rec);
      };
      recording.current = rec;
      recorder.start();
      // The recording stops by itself at the Site's longest length.
      rec.timer = setTimeout(() => {
        if (recorder.state !== "inactive") recorder.stop();
      }, mode?.maxDurationMs ?? 120_000);
      setListening(true);
    },
    [send, mode],
  );

  const start = useCallback(
    (typed: string) => {
      if (siteModel) {
        void startRecording(typed);
        return;
      }
      const Ctor = recognitionCtor();
      if (!Ctor || active.current) return;
      const recognition = new Ctor();
      recognition.continuous = true;
      recognition.interimResults = true;
      recognition.lang = navigator.language;
      recognition.onresult = (e) =>
        setTextRef.current(appendSpoken(typed, transcriptOf(e.results)));
      recognition.onerror = (e) => setError(ERROR_MESSAGES[e.error] ?? null);
      recognition.onend = () => {
        active.current = null;
        setListening(false);
      };
      setError(null);
      try {
        recognition.start();
      } catch (err) {
        console.error("speech recognition failed to start", err);
        setError("Dictation could not start.");
        return;
      }
      active.current = recognition;
      setListening(true);
    },
    [siteModel, startRecording],
  );

  useEffect(
    () => () => {
      active.current?.abort();
      const rec = recording.current;
      if (rec) {
        rec.cancelled = true;
        if (rec.recorder.state !== "inactive") rec.recorder.stop();
      }
      upload.current?.abort();
    },
    [],
  );

  return {
    // Site model dictation always shows the mic: a browser that cannot record says so on click.
    supported: siteModel || recognitionSupported,
    listening,
    transcribing,
    siteModel: siteModel ? (mode?.modelLabel ?? "the Site's model") : null,
    error,
    start,
    stop,
    cancel,
  };
}
