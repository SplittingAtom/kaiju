"use client";

import { CircleAlertIcon, HandIcon, LoaderCircleIcon, PanelRightOpenIcon } from "lucide-react";
import type { ReactNode, RefObject } from "react";
import type { StripGlow, StripStatus } from "../../lib/chat/edge-glow";
import { ariaKeyShortcuts, command } from "../../lib/shell/commands";
import type { FlashPhase } from "../shell/use-flash";
import styles from "../shell/shell.module.css";

const COLLAPSE = command("collapse-conversation");

const STATUS_ICON: Readonly<Record<StripGlow, typeof HandIcon>> = {
  running: LoaderCircleIcon,
  waiting: HandIcon,
  error: CircleAlertIcon,
};

/**
 * A collapsed conversation (KOBE-913): a slim strip. Its expand button fills the strip: it expands
 * the conversation again. The strip glows from the run's state (`status`): steady green while the
 * agent works, pulsing green while the run waits for the member, red that flashes (twice a second,
 * for three seconds, `flash`) and then stays after a failure; app/chat-global.css draws it from the
 * theme tokens, round the whole strip. The state is never colour alone: an icon and a word show on
 * the strip, the button's accessible name says it ("Conversation collapsed: waiting for your
 * approval"), and a live region announces it as it changes.
 *
 * `gauge` (KOBE-921) sits at the strip's bottom, a sibling after the button, never inside it (no
 * interactive element nested in another): the thread's context gauge, drawn vertically. Kept apart
 * from the conversation column so a split conversation's pane can fold to the same strip.
 */
export function ConversationStrip({
  status,
  flash,
  onExpand,
  stripRef,
  controls,
  gauge,
  title,
  expandLabel = "Expand the conversation",
  shortcut = true,
}: {
  readonly status: StripStatus | null;
  readonly flash: FlashPhase | null;
  readonly onExpand: () => void;
  readonly stripRef: RefObject<HTMLButtonElement | null>;
  /** The id of the conversation element the strip stands for (`aria-controls`). */
  readonly controls: string;
  /** The strip's context gauge, at its bottom; absent: none. */
  readonly gauge?: ReactNode;
  /** A split pane's strip (KOBE-918): its conversation's title, the word shown while idle. */
  readonly title?: string;
  /** What the button does (its description and tooltip). */
  readonly expandLabel?: string;
  /** The button names the column's shortcut (Mod+Shift+.); a pane's strip has none. */
  readonly shortcut?: boolean;
}) {
  const Icon = status ? STATUS_ICON[status.glow] : null;
  return (
    <div
      className={styles.strip}
      data-conversation-strip
      {...(status ? { "data-kaiju-strip-glow": status.glow } : {})}
      {...(flash ? { "data-flash": flash } : {})}
    >
      <button
        ref={stripRef}
        type="button"
        className={styles.stripButton}
        aria-label={status?.name ?? (title ? `${title} collapsed` : "Conversation collapsed")}
        aria-description={expandLabel}
        aria-expanded={false}
        aria-controls={controls}
        {...(shortcut ? { "aria-keyshortcuts": ariaKeyShortcuts(COLLAPSE.shortcut ?? "") } : {})}
        title={expandLabel}
        onClick={onExpand}
      >
        <PanelRightOpenIcon className="size-4 shrink-0" aria-hidden />
        {Icon && <Icon className={styles.stripIcon} aria-hidden data-strip-icon={status?.glow} />}
        <span className={styles.stripText} aria-hidden>
          {status?.text ?? title ?? "Conversation"}
        </span>
      </button>
      {gauge != null && (
        <div className={styles.stripGauge} data-strip-gauge>
          {gauge}
        </div>
      )}
      <p role="status" className="sr-only">
        {status?.name ?? ""}
      </p>
    </div>
  );
}
