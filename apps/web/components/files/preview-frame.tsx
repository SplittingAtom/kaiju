"use client";

/**
 * A workspace HTML file's Rendered tab with its preview tools (KOBE-880, html-iteration HI12):
 * width presets (Phone 390, Tablet 820, Desktop), zoom, Reload (in the file editor's toolbar row
 * when it sits in one, KOBE-970; otherwise a row of their own); the page's script errors counted
 * on a badge and listed, with Send to agent (the composer's gated insert, as an app's text);
 * Pick an element, which adds a chip naming it to the composer on screen.
 *
 * The page stays in the frame served by the server's frame routes, unchanged: sandboxed without
 * `allow-same-origin` (opaque origin, no network). The routes put a small bridge script first in
 * the document (`PREVIEW_BRIDGE`, allowed by the frame's existing `script-src 'unsafe-inline'`).
 * Messages are taken only from this frame's own window, from an opaque origin, and only in the
 * bridge's strict, bounded shapes; their text is shown as text, never as markup. The host sends
 * the frame only `{type: "pick", on}`.
 */
import { useContext, useEffect, useRef, useState } from "react";
import {
  PREVIEW_ERRORS_MAX,
  PREVIEW_MESSAGE_TAG,
  type PreviewError,
  type PreviewHostMessage,
} from "@kaiju/protocol";
import { ARTIFACT_FRAME_SANDBOX } from "../../lib/chat/artifacts";
import {
  describePick,
  errorsForAgent,
  frameMessageOf,
  sourceLineOf,
  widthOf,
  type PreviewWidth,
} from "../../lib/files/preview-tools";
import { ChatSessionContext } from "../chat/kaiju-runtime";
import { Button } from "../ui/button";
import { FileToolbar } from "./file-toolbar";
import { previewTools } from "./preview-toolbar";
import { useHostedTools } from "./toolbar-slot";

const NO_COMPOSER = "Open a conversation to send this to the agent.";

export function PreviewFrame({
  src,
  title,
  name,
  source,
}: {
  readonly src: string;
  /** The frame's accessible name. */
  readonly title: string;
  /** The file's name, for chips and error reports. */
  readonly name: string;
  /** The file's text, to find a picked element's line. */
  readonly source?: string | undefined;
}) {
  const session = useContext(ChatSessionContext);
  const frame = useRef<HTMLIFrameElement>(null);
  const [width, setWidth] = useState<PreviewWidth>("desktop");
  const [zoom, setZoom] = useState(1);
  const [load, setLoad] = useState(0);
  const [errors, setErrors] = useState<readonly PreviewError[]>([]);
  const [errorsOpen, setErrorsOpen] = useState(false);
  const [picking, setPickingState] = useState(false);
  // Whether the member asked for a pick: the page's own script shares the bridge's window and can
  // post a pick at any time, so a pick counts only while this is on, and only once (KOBE-880 review).
  const pickWanted = useRef(false);
  const setPicking = (on: boolean) => {
    pickWanted.current = on;
    setPickingState(on);
  };
  const [notice, setNotice] = useState<string | undefined>(undefined);

  // The latest file text and session for the message handler, which stays subscribed.
  const latest = useRef({ source, session, name });
  latest.current = { source, session, name };

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const message = frameMessageOf(event, frame.current?.contentWindow);
      if (message === undefined) return;
      if (message.type === "error") {
        setErrors((list) => (list.length >= PREVIEW_ERRORS_MAX ? list : [...list, message]));
        return;
      }
      if (message.type === "pick" && !pickWanted.current) return;
      setPicking(false);
      if (message.type === "pick-end") return;
      const { source: text, session: chat, name: file } = latest.current;
      const label = describePick(message, file, sourceLineOf(text, message));
      const added = chat?.pagePicks.add(label) ?? false;
      setNotice(added ? `Added to your message: ${label}` : NO_COMPOSER);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  const tell = (on: boolean) => {
    const message: PreviewHostMessage = { tag: PREVIEW_MESSAGE_TAG, type: "pick", on };
    // The frame's origin is opaque, so no narrower target exists; the message holds one flag.
    frame.current?.contentWindow?.postMessage(message, "*");
  };
  const togglePick = () => {
    const on = !picking;
    setPicking(on);
    setNotice(on ? "Click an element in the page; Escape cancels." : undefined);
    tell(on);
  };
  const reload = () => {
    setLoad((n) => n + 1);
    setErrors([]);
    setErrorsOpen(false);
    setPicking(false);
    setNotice(undefined);
  };
  const sendErrors = () => {
    const draft = session?.pagePicks.target();
    const sent =
      draft !== undefined &&
      session !== null &&
      session.composerInserts.request(draft, errorsForAgent(name, errors), "the page's errors");
    setNotice(sent ? "The errors are in your message: check them before you send." : NO_COMPOSER);
  };

  const tools = previewTools({
    width,
    zoom,
    picking,
    canPick: session !== null,
    errorCount: errors.length,
    errorsOpen,
    onWidth: setWidth,
    onZoom: setZoom,
    onReload: reload,
    onPick: togglePick,
    onErrors: () => setErrorsOpen((open) => !open),
  });
  const hosted = useHostedTools([tools]);
  const px = widthOf(width);
  return (
    <div className="flex min-h-80 min-w-0 flex-1 flex-col">
      {!hosted && <FileToolbar label="Preview tools" groups={[tools]} />}
      {errorsOpen && errors.length > 0 && (
        <ErrorList errors={errors} canSend={session !== null} onSend={sendErrors} />
      )}
      {notice !== undefined && (
        <p
          role="status"
          aria-label="Preview notice"
          className="text-muted-foreground truncate pb-1 text-xs"
        >
          {notice}
        </p>
      )}
      <div className="min-h-0 flex-1 overflow-auto rounded-md border">
        <div
          className="h-full"
          style={{ width: px === undefined ? "100%" : px * zoom, minHeight: "20rem" }}
        >
          <iframe
            key={load}
            ref={frame}
            title={title}
            src={src}
            sandbox={ARTIFACT_FRAME_SANDBOX}
            referrerPolicy="no-referrer"
            onLoad={() => setPicking(false)}
            className="block border-0 bg-white"
            style={{
              width: px === undefined ? `${100 / zoom}%` : `${px}px`,
              height: `${100 / zoom}%`,
              transform: `scale(${zoom})`,
              transformOrigin: "0 0",
            }}
          />
        </div>
      </div>
    </div>
  );
}

function ErrorList({
  errors,
  canSend,
  onSend,
}: {
  readonly errors: readonly PreviewError[];
  readonly canSend: boolean;
  onSend(): void;
}) {
  return (
    <div className="mb-1 flex max-h-40 shrink-0 flex-col gap-1 overflow-auto rounded-md border p-2 text-xs">
      <ul aria-label="Page errors" className="flex flex-col gap-0.5 font-mono">
        {errors.map((e, i) => (
          <li key={i} className="break-words">
            {e.message}
            {e.line !== undefined && (
              <span className="text-muted-foreground">{` (line ${e.line})`}</span>
            )}
          </li>
        ))}
      </ul>
      <div>
        <Button type="button" size="xs" variant="outline" disabled={!canSend} onClick={onSend}>
          Send to agent
        </Button>
      </div>
    </div>
  );
}
