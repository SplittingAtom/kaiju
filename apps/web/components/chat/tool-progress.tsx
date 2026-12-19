import type { KaijuEventPayload } from "@kaiju/protocol";

/** Shown numbers keep at most two decimals (a server may report fractions). */
const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });

/**
 * A running connector call's latest progress (KOBE-985, MCP-3): the server's message and, when it
 * gave a total, a bar with "progress of total"; without a total, the count alone. Polite live
 * region, so screen readers hear updates without being interrupted.
 */
export function ToolProgress({
  progress,
}: {
  readonly progress: KaijuEventPayload<"tool.progress">;
}) {
  const { total, message } = progress;
  const done = total === undefined ? progress.progress : Math.min(progress.progress, total);
  const count =
    total === undefined ? number.format(done) : `${number.format(done)} of ${number.format(total)}`;
  return (
    <div
      className="text-muted-foreground flex flex-col gap-1 py-1 text-xs"
      role="status"
      aria-live="polite"
      data-kaiju-tool-progress
    >
      <span className="flex min-w-0 gap-2">
        {message !== undefined && <span className="min-w-0 truncate">{message}</span>}
        <span className="ms-auto shrink-0 tabular-nums">{count}</span>
      </span>
      {total !== undefined && (
        <progress
          className="h-1 w-full"
          max={total}
          value={done}
          aria-label="Progress"
          aria-valuetext={count}
        />
      )}
    </div>
  );
}
