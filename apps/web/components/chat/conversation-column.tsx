"use client";

import { CircleAlertIcon, HandIcon, LoaderCircleIcon, PanelRightOpenIcon } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";
import type { StripGlow, StripStatus } from "../../lib/chat/edge-glow";
import { initialThreadState } from "../../lib/chat/thread-state";
import { ariaKeyShortcuts, command } from "../../lib/shell/commands";
import { useColumns } from "../shell/column-state";
import { IconAction } from "../shell/icon-action";
import { useFlash, type FlashPhase } from "../shell/use-flash";
import styles from "../shell/shell.module.css";
import { useStripStatus } from "./edge-glow";
import { useKaijuExtras } from "./kaiju-runtime";

const DRAFT_STATE = initialThreadState(null);
const MAIN_ID = "kaiju-chat-main";
const COLLAPSE = command("collapse-conversation");

const STATUS_ICON: Readonly<Record<StripGlow, typeof HandIcon>> = {
  running: LoaderCircleIcon,
  waiting: HandIcon,
  error: CircleAlertIcon,
};

/**
 * The conversation collapsed (KOBE-913): a slim strip on the window's right edge. The whole strip
 * is one button that expands the column again. It glows from the run's state (`stripStatus`):
 * steady green while the agent works, pulsing green while the run waits for the member, red that
 * flashes (twice a second, for three seconds) and then stays after a failure; app/chat-global.css
 * draws it from the theme tokens. The state is never colour alone: an icon and a word show on the
 * strip, its accessible name says it ("Conversation collapsed: waiting for your approval"), and a
 * live region announces it as it changes.
 */
function ConversationStrip({
  status,
  flash,
  onExpand,
  stripRef,
}: {
  readonly status: StripStatus | null;
  readonly flash: FlashPhase | null;
  readonly onExpand: () => void;
  readonly stripRef: React.RefObject<HTMLButtonElement | null>;
}) {
  const Icon = status ? STATUS_ICON[status.glow] : null;
  return (
    <div className={styles.strip} data-conversation-strip>
      <button
        ref={stripRef}
        type="button"
        className={styles.stripButton}
        aria-label={status?.name ?? "Conversation collapsed"}
        aria-description="Expand the conversation"
        aria-expanded={false}
        aria-controls={MAIN_ID}
        aria-keyshortcuts={ariaKeyShortcuts(COLLAPSE.shortcut ?? "")}
        title="Expand the conversation"
        onClick={onExpand}
        {...(status ? { "data-kaiju-strip-glow": status.glow } : {})}
        {...(flash ? { "data-flash": flash } : {})}
      >
        <PanelRightOpenIcon className="size-4 shrink-0" aria-hidden />
        {Icon && <Icon className={styles.stripIcon} aria-hidden data-strip-icon={status?.glow} />}
        <span className={styles.stripText} aria-hidden>
          {status?.text ?? "Conversation"}
        </span>
      </button>
      <p role="status" className="sr-only">
        {status?.name ?? ""}
      </p>
    </div>
  );
}

/**
 * The conversation column (KOBE-913): the conversation itself, or its strip while the member
 * collapsed it. The conversation stays mounted (hidden) under the strip, so its draft, scroll and
 * run keep going. Focus follows: collapsing from inside moves it to the strip, expanding from the
 * strip moves it back to the conversation.
 */
export function ConversationColumn({
  className,
  children,
}: {
  readonly className?: string | undefined;
  readonly children: ReactNode;
}) {
  const columns = useColumns();
  const collapsed = columns?.conversationCollapsed ?? false;
  const extras = useKaijuExtras();
  const status = useStripStatus(extras?.state ?? DRAFT_STATE);
  const flash = useFlash(collapsed && status?.glow === "error" ? (status.noticeId ?? null) : null);
  const main = useRef<HTMLElement>(null);
  const strip = useRef<HTMLButtonElement>(null);
  const was = useRef(collapsed);
  useEffect(() => {
    if (was.current === collapsed) return;
    was.current = collapsed;
    const active = document.activeElement;
    const lost = active === null || active === document.body;
    if (collapsed && (lost || main.current?.contains(active))) strip.current?.focus();
    if (!collapsed && lost) main.current?.focus();
  }, [collapsed]);
  return (
    <>
      {collapsed && (
        <ConversationStrip
          status={status}
          flash={flash}
          stripRef={strip}
          onExpand={() => columns?.collapse("conversation", false)}
        />
      )}
      <main ref={main} id={MAIN_ID} className={className} tabIndex={-1} hidden={collapsed}>
        {children}
      </main>
    </>
  );
}

/**
 * Collapse the conversation (KOBE-913), at the end of the conversation's header: only in the chat
 * shell, where the artifact column is a column with something open in it (else nothing would be
 * left to read).
 */
export function CollapseConversationButton() {
  const columns = useColumns();
  if (!columns || columns.blocker !== null) return null;
  return (
    <IconAction
      command="collapse-conversation"
      size="sm"
      side="left"
      className="ms-auto"
      aria-expanded
      aria-controls={MAIN_ID}
      onClick={() => columns.collapse("conversation", true)}
    />
  );
}
