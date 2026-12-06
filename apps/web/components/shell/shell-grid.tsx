import type { CSSProperties, ReactNode } from "react";
import { ARTIFACT_WIDTH_VAR } from "../../lib/chat/artifact-tabs";
import { RAIL_WIDTH_VAR } from "../../lib/shell/rail-width";
import styles from "./shell.module.css";

/**
 * The workspace grid under the bar (CE5–CE7, KOBE-197): rail, artifact column, conversation. The
 * artifact column takes no space while empty, so the conversation fills what the rail leaves.
 *
 * Slots for the Phase A tickets that plug in here:
 * - rail: the workspace rail (A2, KOBE-198), 280 px or 48 px collapsed; `railWidth` is its
 *   dragged width on wide windows (KOBE-305; null: 280 px), within the columns' floors (CSS);
 * - artifact: the artifact tabs (A4, KOBE-200), drag-resizable against the conversation;
 *   `artifactWidth` is the dragged width in px (null: half the space right of the rail);
 * - breakpoints (CE7, CE8, KOBE-201, `lib/shell/layout.ts`): under 820 px the artifact column is a
 *   sheet, shown while `artifactSheet` (the member opened an artifact); under 768 px one column;
 * - collapsed columns (KOBE-913, `lib/shell/columns.ts`): from 820 px the artifact column or the
 *   conversation may be a 48 px strip (`artifactCollapsed`, `conversationCollapsed`).
 *
 * Each region is a floating card (KOBE-554, after Catalyst's query tool) with `kaiju-panel`, so it
 * glows on hover like the cards inside it (KOBE-550); the card itself is in shell.module.css.
 */
export function ShellGrid({
  rail,
  artifact,
  conversation,
  artifactWidth = null,
  railWidth = null,
  artifactSheet = false,
  artifactHidden = false,
  artifactCollapsed = false,
  conversationCollapsed = false,
}: {
  readonly rail: ReactNode;
  readonly artifact: ReactNode;
  readonly conversation: ReactNode;
  readonly artifactWidth?: number | null;
  readonly railWidth?: number | null;
  readonly artifactSheet?: boolean;
  /** The member hid the column (CE23, KOBE-225): no space, its tabs and previews stay mounted. */
  readonly artifactHidden?: boolean;
  /** KOBE-913: the artifact column shows as a strip on its left edge (applied from 820 px). */
  readonly artifactCollapsed?: boolean;
  /** KOBE-913: the conversation shows as a strip on the right edge; the column takes its width. */
  readonly conversationCollapsed?: boolean;
}) {
  const vars = {
    ...(artifactWidth === null ? {} : { [ARTIFACT_WIDTH_VAR]: `${artifactWidth}px` }),
    ...(railWidth === null ? {} : { [RAIL_WIDTH_VAR]: `${railWidth}px` }),
  };
  const style = Object.keys(vars).length === 0 ? undefined : (vars as CSSProperties);
  return (
    <div
      className={styles.grid}
      style={style}
      {...(artifactCollapsed ? { "data-artifact-collapsed": "" } : {})}
      {...(conversationCollapsed ? { "data-conversation-collapsed": "" } : {})}
    >
      <div className={`${styles.rail} kaiju-panel`} data-shell-region="rail">
        {rail}
      </div>
      <div
        id="kaiju-artifact-column"
        // As a sheet (under 820 px) it is an overlay with the drawer's shadow and no scrim, not a
        // column: the hover glow would replace that elevation, so it has none (KOBE-554).
        className={artifactSheet ? styles.artifact : `${styles.artifact} kaiju-panel`}
        data-shell-region="artifact"
        {...(artifactSheet ? { "data-sheet-open": "" } : {})}
        {...(artifactHidden ? { "data-hidden": "" } : {})}
      >
        {artifact}
      </div>
      <div className={`${styles.conversation} kaiju-panel`} data-shell-region="conversation">
        {conversation}
      </div>
    </div>
  );
}
