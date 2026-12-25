"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import type { RailApp } from "../../lib/apps/app-cards";
import type { ToolCallAnswer } from "../../lib/apps/host-bridge";
import { AppFrame } from "../apps/app-frame";
import { useAppComposer } from "../apps/use-app-composer";
import { useThreadSettled } from "../chat/thread-on-screen";
import { OpenedPicker } from "./rail-picker-opening";
import { useChatSession, useKaijuExtras } from "../chat/kaiju-runtime";
import styles from "./workspace-rail.module.css";

export { PICKER_RAIL_PX } from "../../lib/shell/rail-width";

/**
 * The Workspace Rail's app sections (KOBE-1129, WR-4; the Apps tab's Pickers before, KOBE-460,
 * spec MA3 as amended 2026-10-20): one section per live app a Site admin placed in the rail
 * (KOBE-531), in the order placed. An open section's app runs live, in the cards' frame (`AppFrame`: the member frame route, its header CSP and
 * sandbox, the same host bridge), laid out like the Files tree: it fills the section and scrolls
 * inside it.
 *
 * It has no card and no thread of its own. Its `ui/message` fills the draft of the conversation
 * on screen (or the new-conversation draft) and never sends; its context is a chip there; its
 * calls name the thread on screen, which the server checks like a card's thread (readable, the
 * connector not off there). It opens with its opening tool's result, called for it when shown
 * (`OpenedPicker`), as a card opens with its stored one. Nothing is written to a thread. It runs
 * only while its section is open in an expanded rail; elsewhere the frame is removed and reloads
 * when shown again. One whose connector is off in this conversation says so.
 */
const CARD_KEY = "rail-picker";
/** The opening tool's arguments, as a rail launch sends them (MA11). */
const OPENING_INPUT: Record<string, unknown> = Object.freeze({});

const offNote = (app: RailApp) =>
  `${app.connectorName} is off in this conversation. Turn it on from the + menu to use ${app.title}.`;

/** Whether the picker's connector is off for the draft or thread on screen. */
function useConnectorOff(app: RailApp | null, threadId: string | null) {
  const session = useChatSession();
  const draftOff = useSyncExternalStore(
    session.draftConnectors.subscribe,
    session.draftConnectors.snapshot,
    session.draftConnectors.snapshot,
  );
  // A thread's off set lives on the server: a refused call tells (and a later answer clears it).
  const [offIn, setOffIn] = useState<string | null>(null);
  const off =
    app !== null &&
    (threadId === null ? draftOff.has(app.connectorId) : offIn === `${threadId}:${app.appId}`);
  // Keyed by the thread the call was sent for, not the one on screen when it answers (LOW-3).
  const onCall = (answer: ToolCallAnswer, calledFor: string | null) => {
    if (calledFor === null || app === null) return;
    const key = `${calledFor}:${app.appId}`;
    if (!answer.ok && answer.code === "connector_off") setOffIn(key);
    else if (offIn === key) setOffIn(null);
  };
  return { off, onCall };
}

function LivePicker({
  app,
  visible,
  threadId,
  onUnavailable,
  onOpened,
}: {
  readonly app: RailApp;
  readonly visible: boolean;
  readonly threadId: string | null;
  onUnavailable(): void;
  onOpened?: ((result: Record<string, unknown> | null) => void) | undefined;
}) {
  const session = useChatSession();
  // A thread being opened is first shown as a new conversation: the opening waits for it.
  const threadReady = useThreadSettled(threadId);
  const composer = useAppComposer(
    {
      appId: app.appId,
      connectorId: app.connectorId,
      templateSha256: app.sha256,
      title: app.title,
    },
    { newConversation: true, active: visible },
  );
  const { off, onCall } = useConnectorOff(app, threadId);
  const answered = (answer: ToolCallAnswer, calledFor: string | null) => {
    onCall(answer, calledFor);
    if (!answer.ok && answer.code === "app_not_available") onUnavailable();
  };
  if (off && threadId === null) {
    return <p className={styles.pickerNote}>{offNote(app)}</p>;
  }
  return (
    <>
      {off && (
        <p role="status" className={styles.pickerNote}>
          {offNote(app)}
        </p>
      )}
      <OpenedPicker
        app={app}
        teamId={session.teamId}
        threadId={threadId}
        ready={threadReady}
        onAnswer={answered}
      >
        {(result) => (
          <>
            <Opened result={result} onOpened={onOpened} />
            <AppFrame
              app={app}
              teamId={session.teamId}
              cardKey={CARD_KEY}
              placement="rail"
              threadId={threadId}
              toolInput={OPENING_INPUT}
              toolResult={result}
              onCall={answered}
              onMessage={composer.onMessage}
              onModelContext={composer.onModelContext}
              onDrag={composer.onDrag}
              onDisplayMode={() => "inline"}
            />
          </>
        )}
      </OpenedPicker>
    </>
  );
}

/**
 * One app's section in the Workspace Rail (KOBE-1129, WR-4): the app runs live while its section
 * is open in an expanded rail; closing the section (or collapsing the rail) removes the frame
 * (it gets ui/resource-teardown), so a closed app calls nothing. `reloadKey` loads it again
 * (the header's Reload); `onOpened` hands its opening result up for Open full.
 */
export function RailAppSection({
  app,
  reloadKey,
  onUnavailable,
  onOpened,
}: {
  readonly app: RailApp;
  readonly reloadKey: number;
  /** A call found the app no longer live: the apps list is read again. */
  onUnavailable(): void;
  /** The opening result once the app is open (null again when it unloads). */
  onOpened?: ((result: Record<string, unknown> | null) => void) | undefined;
}) {
  const threadId = useKaijuExtras()?.state.threadId ?? null;
  useEffect(() => () => onOpened?.(null), [onOpened]);
  return (
    <div className={styles.appSection} data-kaiju-rail-picker={app.appId}>
      <LivePicker
        key={`${app.appId}:${reloadKey}`}
        app={app}
        visible
        threadId={threadId}
        onUnavailable={onUnavailable}
        onOpened={onOpened}
      />
    </div>
  );
}

/** Reports the opening result once it is there. */
function Opened({
  result,
  onOpened,
}: {
  readonly result: unknown;
  onOpened?: ((result: Record<string, unknown> | null) => void) | undefined;
}) {
  useEffect(() => {
    if (typeof result === "object" && result !== null) {
      onOpened?.(result as Record<string, unknown>);
    }
  }, [result, onOpened]);
  return null;
}
