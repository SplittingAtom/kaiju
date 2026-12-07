"use client";

import type { KeyboardEvent } from "react";
import { modelName, type TeamModel } from "../../lib/admin/api/team/models";
import { formatTokens } from "../../lib/admin/usage-format";
import {
  compactedSinceLastCall,
  contextPercent,
  gaugeLabel,
  gaugeLevel,
  newestContextSize,
  type ContextSize,
  type GaugeReading,
} from "../../lib/chat/context-usage";
import { mayOpenContext } from "../../lib/chat/context-viewer";
import { branchContextTokens, headOf, isBrowsing } from "../../lib/chat/head";
import { initialThreadState, type ThreadState } from "../../lib/chat/thread-state";
import { useKaijuExtras } from "../chat/kaiju-runtime";
import { useThreadUsageRead } from "../chat/message-footer";
import { useThreadTeamModels, type TeamModelsLoad } from "../chat/use-team-models";
import { Tooltip, TooltipContent, TooltipTrigger } from "../ui/tooltip";
import { useOpenContextViewer } from "./context-viewer";
import { IconAction } from "./icon-action";
import styles from "./context-gauge.module.css";

const NAME = "Context used";
const DRAFT = initialThreadState(null);

export interface ContextGaugeProps extends GaugeReading {
  /** Compact now (CE15, B9 KOBE-213), offered at red; absent: not offered (a reader's thread). */
  readonly onCompact?: (() => void) | undefined;
  /** Why Compact now is unavailable right now (a run is on): offered, but disabled. */
  readonly compactBlocker?: string | null | undefined;
  /** Opens the context viewer (KOBE-471); absent: not offered (a reader's thread). */
  readonly onOpenContext?: (() => void) | undefined;
  /**
   * "vertical": the collapsed conversation strip's gauge (KOBE-921), a tall bar that fills from
   * the bottom, or the bare count without a window, with its tooltip to the left. Default: the
   * short horizontal bar under the composer.
   */
  readonly orientation?: GaugeOrientation | undefined;
}

export type GaugeOrientation = "horizontal" | "vertical";

/** Enter or Space on the gauge opens the viewer, as a click does. */
function openProps(open: (() => void) | undefined) {
  if (open === undefined) return {};
  return {
    "aria-haspopup": "dialog" as const,
    "data-context-open": "",
    onClick: open,
    onKeyDown: (e: KeyboardEvent<HTMLElement>) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      e.preventDefault();
      open();
    },
  };
}

/**
 * How full the thread's context is (CE14, KOBE-211): a short bar, green below 65%, orange from
 * 65%, red from 85%, with "142k of 200k tokens (71%) · <model>" as its tooltip and value text
 * ("· counted by <model>" when another model counted them). Without a context window it shows the
 * token count only. Content, so text and a meter rather
 * than an IconAction; it shares IconAction's tooltip provider and delay. Vertical (KOBE-921, the
 * collapsed conversation's strip): the same levels, value text and tooltip, the fill rising from
 * the bottom, the count without its "tokens" word on screen; Compact now is not offered there.
 */
export function ContextGauge({
  tokens,
  window,
  model,
  countedBy,
  onCompact,
  compactBlocker,
  onOpenContext,
  orientation = "horizontal",
}: ContextGaugeProps) {
  const label = gaugeLabel({ tokens, window, model, countedBy });
  const used = tokens;
  const percent = window === null ? 0 : contextPercent(used, window);
  const level = gaugeLevel(percent);
  const vertical = orientation === "vertical";
  const offerCompact = !vertical && window !== null && level === "full" && onCompact !== undefined;
  const open = openProps(onOpenContext);
  const filled = `${Math.min(percent, 100)}%`;
  const face =
    window === null ? (
      <span
        className={vertical ? styles.tokensVertical : styles.tokens}
        tabIndex={0}
        data-context-gauge
        data-orientation={orientation}
        {...open}
      >
        <span className="sr-only">{NAME}: </span>
        {formatTokens(used)}
        {vertical ? <span className="sr-only"> tokens</span> : " tokens"}
      </span>
    ) : (
      <div
        role="meter"
        aria-label={NAME}
        aria-valuemin={0}
        aria-valuemax={window}
        aria-valuenow={Math.min(used, window)}
        aria-valuetext={label}
        data-level={level}
        data-context-gauge
        data-orientation={orientation}
        tabIndex={0}
        className={vertical ? styles.meterVertical : styles.meter}
        {...open}
      >
        <span className={styles.fill} style={vertical ? { height: filled } : { width: filled }} />
      </div>
    );
  return (
    <span className={vertical ? styles.gaugeVertical : styles.gauge}>
      <Tooltip>
        <TooltipTrigger asChild>{face}</TooltipTrigger>
        <TooltipContent side={vertical ? "left" : "top"}>
          {label}
          {onOpenContext !== undefined && (
            <span className={styles.tooltipLine}>Click to see the context</span>
          )}
          {offerCompact && <span className={styles.tooltipLine}>Compact this thread</span>}
        </TooltipContent>
      </Tooltip>
      {offerCompact && (
        <IconAction
          command="compact-thread"
          size="sm"
          aria-disabled={compactBlocker != null}
          description={compactBlocker ?? undefined}
          onClick={compactBlocker == null ? onCompact : undefined}
        />
      )}
    </span>
  );
}

/** The catalog entry that counted the tokens: by alias (streamed) or gateway model (run_usage). */
function counterOf(models: readonly TeamModel[], size: ContextSize): TeamModel | string | null {
  const c = size.counter;
  if (c === null) return null;
  const found =
    "alias" in c
      ? models.find((m) => m.alias === c.alias)
      : models.find((m) => m.gatewayModel === c.gatewayModel);
  return found ?? ("alias" in c ? c.alias : c.gatewayModel);
}

/**
 * The model the thread runs with next (the agent's pin, the thread's choice, else the team
 * default) and its context window: the gauge's scale, and CT16's check on the branch bar.
 */
export function threadScale(
  loaded: TeamModelsLoad,
  pins: {
    readonly agentModel?: string | null | undefined;
    readonly model?: string | null | undefined;
  },
): { readonly alias: string | null; readonly scale: TeamModel | undefined } {
  const models = loaded.status === "ready" ? loaded.data.models : [];
  const teamDefault = loaded.status === "ready" ? loaded.data.default : null;
  const alias = pins.agentModel ?? pins.model ?? teamDefault;
  return { alias, scale: models.find((m) => m.alias === alias) };
}

/**
 * The context size the gauge shows: the newest call's prompt; on a browsed branch (CT3, CT16) the
 * newest call on that branch, as its entries recorded it (unknown after a compaction there).
 */
export function gaugeSize(
  state: ThreadState,
  read: ReturnType<typeof useThreadUsageRead>,
): ContextSize | null {
  if (isBrowsing(state)) {
    const tokens = branchContextTokens(state.entries, headOf(state));
    return typeof tokens === "number" ? { tokens, counter: null } : null;
  }
  return newestContextSize(
    state.live,
    read && { afterRun: read.afterRun, latestCall: read.usage.latestCall },
    compactedSinceLastCall(state.entries),
  );
}

/** What the open thread's gauge reads: its size, the scale's window and who counted. */
export interface ThreadContextReading {
  readonly size: ContextSize;
  readonly window: number | null;
  readonly alias: string | null;
  readonly scale: TeamModel | undefined;
  readonly models: readonly TeamModel[];
}

/**
 * The open thread's context reading, as its gauge shows it (below); null when the gauge shows
 * nothing (no thread, still loading, no call yet or compacted since).
 */
export function useThreadContextReading(): ThreadContextReading | null {
  const extras = useKaijuExtras();
  const state = extras?.state ?? DRAFT;
  const loaded = useThreadTeamModels();
  const read = useThreadUsageRead();
  if (!extras || state.threadId === null || state.phase !== "ready") return null;
  const size = gaugeSize(state, read);
  if (size === null) return null;
  const models = loaded.status === "ready" ? loaded.data.models : [];
  const { alias, scale } = threadScale(loaded, {
    agentModel: state.agentModel,
    model: state.summary?.model,
  });
  return { size, window: scale?.contextWindow ?? null, alias, scale, models };
}

/**
 * The share of the open thread's context window in use, the gauge's own figure (KOBE-840: the +
 * button's memory dot reads it); null without a reading or a window.
 */
export function useThreadContextPercent(): number | null {
  const reading = useThreadContextReading();
  if (reading === null || reading.window === null) return null;
  return contextPercent(reading.size.tokens, reading.window);
}

/**
 * The open thread's gauge, at the end of the row under the composer (KOBE-418). The value is the
 * newest model call's prompt: run_usage on load and after each run, each streamed assistant
 * message during one; unknown (no gauge) before the first call and after a compaction until the
 * next. The scale is the model the thread runs
 * with next (the agent's pin, the thread's choice, else the team default), so a model change
 * re-scales the same fill; when another model counted the tokens, the text says which. The
 * collapsed conversation's strip shows the same reading vertically (KOBE-921).
 */
export function ThreadContextGauge({
  onCompact,
  compactBlocker,
  orientation,
}: Pick<ContextGaugeProps, "onCompact" | "compactBlocker" | "orientation"> = {}) {
  const reading = useThreadContextReading();
  const extras = useKaijuExtras();
  const openViewer = useOpenContextViewer();
  if (reading === null) return null;
  const { size, window, alias, scale, models } = reading;
  // Owner only (CV2, KOBE-471): a shared reader's gauge offers nothing.
  const owner = openViewer !== null && mayOpenContext(extras?.state.summary);
  const counter = counterOf(models, size);
  const counterIsScale =
    counter === null || (typeof counter === "string" ? counter === alias : counter === scale);
  const name = (m: TeamModel | string) => (typeof m === "string" ? m : modelName(m));
  return (
    <ContextGauge
      tokens={size.tokens}
      window={window}
      model={scale ? modelName(scale) : alias}
      countedBy={counterIsScale ? null : name(counter)}
      onCompact={onCompact}
      compactBlocker={compactBlocker}
      onOpenContext={owner ? () => openViewer(window) : undefined}
      orientation={orientation}
    />
  );
}
