"use client";

import { useState } from "react";
import {
  getSystemHealthDetails,
  type CheckStatus,
  type HealthDetails,
} from "../../../lib/admin/api/site/system-health";
import type { ApiResult } from "../../../lib/api/client";
import { HEALTH_STATUS } from "../health-status";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableRowHeader,
} from "../../ui/console";

/**
 * Parts of the System health page (KOBE-931): the 24 h strip of a check and the Details tables.
 */

/** "40 s ago", "5 min ago", "3 h ago"; "not yet" without a time. */
export function agoText(at: string | null, now: number = Date.now()): string {
  if (at === null) return "not yet";
  const t = Date.parse(at);
  if (Number.isNaN(t)) return "not yet";
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return `${s} s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h} h ago` : `${Math.floor(h / 24)} d ago`;
}

const ORDER: readonly CheckStatus[] = ["red", "yellow", "unknown", "green", "not_configured"];

/** The strip's words: how many 15-minute periods had each status (screen readers, tooltips). */
export function historyText(cells: readonly (CheckStatus | null)[]): string {
  const counts = new Map<CheckStatus | null, number>();
  for (const c of cells) counts.set(c, (counts.get(c) ?? 0) + 1);
  const parts = ORDER.flatMap((s) => {
    const n = counts.get(s) ?? 0;
    return n === 0 ? [] : [`${HEALTH_STATUS[s].text} ${n}`];
  });
  const none = counts.get(null) ?? 0;
  if (none > 0) parts.push(`no result ${none}`);
  return `Last 24 hours in 15-minute periods: ${parts.join(", ") || "no result"}`;
}

/** 96 cells, oldest first; the text alternative says how many periods had each status. */
export function HistoryStrip({ cells }: { readonly cells: readonly (CheckStatus | null)[] }) {
  const text = historyText(cells);
  return (
    <div role="img" aria-label={text} title={text} className="flex h-4 w-[288px] items-stretch">
      {cells.map((c, i) => (
        <span
          // Cells are positional (one per 15 minutes); the index is their identity.
          key={i}
          className={`w-[3px] ${c === null ? "bg-transparent" : HEALTH_STATUS[c].fill}`}
        />
      ))}
    </div>
  );
}

const pct = (share: number | null) => (share === null ? "—" : `${Math.round(share * 100)} %`);

type Load =
  | { readonly status: "idle" | "loading" }
  | { readonly status: "error" }
  | { readonly status: "ready"; readonly data: HealthDetails };

/** The Compute card's Details: nodes and Kaiju's services, loaded when opened. */
export function ComputeDetails({
  load = getSystemHealthDetails,
}: {
  readonly load?: () => Promise<ApiResult<HealthDetails>>;
}) {
  const [state, setState] = useState<Load>({ status: "idle" });
  const open = (isOpen: boolean) => {
    if (!isOpen || state.status === "loading") return;
    setState({ status: "loading" });
    load().then(
      (res) => setState(res.ok ? { status: "ready", data: res.data } : { status: "error" }),
      () => setState({ status: "error" }),
    );
  };
  return (
    <details className="mt-3" onToggle={(e) => open((e.currentTarget as HTMLDetailsElement).open)}>
      <summary className="cursor-pointer font-medium">Details: nodes and services</summary>
      {state.status === "loading" && <p role="status">Loading details…</p>}
      {state.status === "error" && <p role="status">Couldn't load the details. Try again.</p>}
      {state.status === "ready" && <DetailTables d={state.data} />}
    </details>
  );
}

function DetailTables({ d }: { readonly d: HealthDetails }) {
  return (
    <>
      {d.nodes.available ? (
        <Table caption="Nodes" className="mt-2">
          <TableHead>
            <TableRow>
              <TableHeader>Node</TableHeader>
              <TableHeader>Ready</TableHeader>
              <TableHeader>Pressure</TableHeader>
              <TableHeader numeric>Kaiju CPU requests</TableHeader>
              <TableHeader numeric>Kaiju memory requests</TableHeader>
              <TableHeader numeric>Root disk used</TableHeader>
            </TableRow>
          </TableHead>
          <TableBody>
            {d.nodes.rows.map((n) => (
              <TableRow key={n.name}>
                <TableRowHeader>{n.name}</TableRowHeader>
                <TableCell>{n.ready ? "Yes" : "No"}</TableCell>
                <TableCell>{n.pressures.length === 0 ? "None" : n.pressures.join(", ")}</TableCell>
                <TableCell numeric>{pct(n.cpuShare)}</TableCell>
                <TableCell numeric>{pct(n.memoryShare)}</TableCell>
                <TableCell numeric>{pct(n.diskShare)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : (
        <p className="mt-2">Nodes: {d.nodes.reason}</p>
      )}
      {d.services.available ? (
        <Table caption="Kaiju services" className="mt-2">
          <TableHead>
            <TableRow>
              <TableHeader>Service</TableHeader>
              <TableHeader numeric>Ready of desired</TableHeader>
              <TableHeader numeric>Restarts</TableHeader>
              <TableHeader>Image tag</TableHeader>
            </TableRow>
          </TableHead>
          <TableBody>
            {d.services.rows.map((s) => (
              <TableRow key={s.component}>
                <TableRowHeader>{s.component}</TableRowHeader>
                <TableCell numeric>
                  {s.ready} of {s.desired}
                </TableCell>
                <TableCell numeric>{s.restarts ?? "—"}</TableCell>
                <TableCell>{s.images.length === 0 ? "—" : s.images.join(", ")}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : (
        <p className="mt-2">Kaiju services: {d.services.reason}</p>
      )}
    </>
  );
}
