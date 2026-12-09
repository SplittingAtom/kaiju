"use client";

import Link from "next/link";
import type { TileData, WorkspaceRow } from "../../lib/admin/api/summary";
import { StatusMark } from "./health-status";

export { StatusMark };

/**
 * The Site home's Workspace ranking and system health summary (KOBE-852). Status is text and an
 * icon shape, never colour alone. The tile links to the System health page (KOBE-931).
 */

export function SystemHealthTile({ d }: { readonly d: TileData["system_health"] }) {
  return (
    <>
      <p className="m-0 mt-1">
        Overall: <StatusMark status={d.status} />
      </p>
      <ul className="m-0 mt-1 list-none p-0 text-sm">
        {d.checks.map((c) => (
          <li key={c.id} className="flex items-start gap-2 py-0.5">
            <StatusMark status={c.status} />
            <span>
              {c.title}: {c.label}
            </span>
          </li>
        ))}
      </ul>
    </>
  );
}

const usd = (n: number) => `$${n.toFixed(2)}`;
const pct = (r: number | null) => (r === null ? "—" : `${Math.round(r * 100)}%`);

function Ranked({
  title,
  rows,
  figure,
  empty,
}: {
  readonly title: string;
  readonly rows: readonly WorkspaceRow[];
  readonly figure: (r: WorkspaceRow) => string;
  readonly empty: string;
}) {
  return (
    <div className="mt-1">
      <p className="m-0 text-sm text-console-muted">{title}</p>
      {rows.length === 0 ? (
        <p className="m-0 text-sm">{empty}</p>
      ) : (
        <ol className="m-0 list-decimal pl-5 text-sm">
          {rows.map((r) => (
            <li key={r.teamId}>
              <Link href={`/admin/site/teams#team-${r.teamId}`}>{r.name}</Link>: {figure(r)}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

export function WorkspacesTile({ d }: { readonly d: TileData["workspaces"] }) {
  return (
    <>
      <Ranked
        title="By spend"
        rows={d.bySpend}
        figure={(r) => usd(r.costUsd)}
        empty="No spend in 7 days."
      />
      <Ranked
        title="By failed runs"
        rows={d.byFailureRate}
        figure={(r) => `${pct(r.failureRate)} (${r.failedRuns} of ${r.runs})`}
        empty="No Workspace with failed runs."
      />
    </>
  );
}
