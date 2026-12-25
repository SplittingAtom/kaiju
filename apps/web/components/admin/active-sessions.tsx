"use client";

import Link from "next/link";
import { useCallback, useContext, useId, useRef, useState } from "react";
import {
  getSiteSessions,
  getTeamSessions,
  type MetricsReason,
  type MetricsStatus,
  type NodeUsage,
  type SessionRow,
  type SiteSessions,
  type TeamSessions,
  type Usage,
} from "../../lib/admin/api/sessions";
import type { ConsoleKind } from "../../lib/admin/nav/types";
import { useVisiblePoll } from "../../lib/admin/use-visible-poll";
import { formatBytes } from "../../lib/files/format";
import {
  Notice,
  Section,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableRowHeader,
} from "../ui/console";
import { ConsoleAccessContext } from "./console-context";
import { DateTime } from "./parts";
import { useSettleReport } from "../ui/settle-gate";

/**
 * Active sessions on the console homes (KOBE-851): what is running now, with CPU and memory from
 * the cluster's metrics API. The Workspace home lists its sessions (member and agent names, never
 * thread titles); the Site home totals per Workspace and summarises the nodes. Refreshed every
 * 20 s while the page is visible. No actions here (a follow-up may add stop/hibernate).
 */

export const SESSIONS_REFRESH_MS = 20_000;
const GUIDE_TEAM = "/docs/admin/team-admin#active-sessions";
const GUIDE_SITE = "/docs/admin/site-admin#active-sessions";

const REASONS: Readonly<Record<MetricsReason, string>> = {
  not_configured: "This site runs no sandboxes on Kubernetes.",
  disabled: "Session metrics are turned off in the Helm chart (sandbox.sessionMetrics.enabled).",
  no_metrics_api:
    "The cluster serves no metrics API: your operator can install metrics-server (k3s includes it).",
  forbidden: "Kaiju may not read the cluster's metrics API: your operator can upgrade the chart.",
  error: "The cluster's metrics API did not answer; Kaiju tries again at the next refresh.",
};

const STATES: Readonly<Record<Exclude<SessionRow["state"], "idle">, string>> = {
  waiting_approval: "Waiting for approval",
  running: "Running",
  queued: "Queued",
};

const percent = (used: number, of: number): string =>
  of > 0 ? ` (${Math.round((used / of) * 100)}%)` : "";

const cores = (n: number): string => n.toFixed(2);

export function formatCpu(used: number, limit?: number | null): string {
  if (limit === undefined || limit === null) return `${cores(used)} cores`;
  return `${cores(used)} of ${limit} cores${percent(used, limit)}`;
}

export function formatMemory(used: number, limit?: number | null): string {
  if (limit === undefined || limit === null) return formatBytes(used);
  return `${formatBytes(used)} of ${formatBytes(limit)}${percent(used, limit)}`;
}

function stateLabel(row: SessionRow, now: number): string {
  if (row.state === "idle") {
    if (!row.hibernatesAt) return "Idle";
    const minutes = Math.max(0, Math.round((Date.parse(row.hibernatesAt) - now) / 60_000));
    return `Idle, hibernates in ${minutes} min`;
  }
  const label = STATES[row.state];
  return row.sandbox === "asleep" ? `${label} (sandbox starting)` : label;
}

function MetricsNotice({
  status,
  guide,
}: {
  readonly status: MetricsStatus;
  readonly guide: string;
}) {
  const titleId = useId();
  if (status.available) return null;
  return (
    <Notice
      tone="info"
      role="status"
      aria-labelledby={titleId}
      title={<span id={titleId}>CPU and memory not available</span>}
    >
      <p>
        {REASONS[status.reason]} <Link href={guide}>About active sessions</Link>
      </p>
    </Notice>
  );
}

/**
 * Loads with `load` every 20 s while visible; keeps the last good answer through a failed poll.
 * A tick while the previous request is still pending is skipped (review L1): a slow answer never
 * piles up requests or spends the per-user limit.
 */
function usePolled<T>(load: () => Promise<{ ok: true; data: T } | { ok: false }>) {
  const [data, setData] = useState<T | null>(null);
  const [failed, setFailed] = useState(false);
  const pending = useRef(false);
  const refresh = useCallback(() => {
    if (pending.current) return;
    pending.current = true;
    load()
      .then(
        (res) => {
          if (res.ok) {
            setData(res.data);
            setFailed(false);
          } else setFailed(true);
        },
        () => setFailed(true),
      )
      .finally(() => {
        pending.current = false;
      });
  }, [load]);
  useVisiblePoll(refresh, SESSIONS_REFRESH_MS);
  useSettleReport(data !== null || failed);
  return { data, failed };
}

const DESCRIPTION = "What is running now. Refreshes every 20 seconds while this page is open.";

function LoadFailed() {
  return <p className="m-0 text-console-muted">Active sessions could not be loaded just now.</p>;
}

function TeamActiveSessions() {
  const { data, failed } = usePolled<TeamSessions>(getTeamSessions);
  const now = Date.now();
  return (
    <Section title="Active sessions" description={DESCRIPTION}>
      {!data && failed && <LoadFailed />}
      {data && (
        <>
          <MetricsNotice status={data.metrics} guide={GUIDE_TEAM} />
          <TeamTotals data={data} />
          {data.sessions.length === 0 ? (
            <p className="m-0">Nothing is running in this Workspace right now.</p>
          ) : (
            <Table caption="Active sessions" hideCaption>
              <TableHead>
                <TableRow>
                  <TableHeader>Member</TableHeader>
                  <TableHeader>Agent</TableHeader>
                  <TableHeader>State</TableHeader>
                  <TableHeader>Started</TableHeader>
                  <TableHeader numeric>CPU</TableHeader>
                  <TableHeader numeric>Memory</TableHeader>
                </TableRow>
              </TableHead>
              <TableBody>
                {data.sessions.map((s) => (
                  <TableRow key={s.member.id}>
                    <TableRowHeader>{s.member.name}</TableRowHeader>
                    <TableCell>{s.agents.length > 0 ? s.agents.join(", ") : "—"}</TableCell>
                    <TableCell>{stateLabel(s, now)}</TableCell>
                    <TableCell>
                      <DateTime value={s.startedAt} compact />
                    </TableCell>
                    <UsageCells
                      usage={s.usage}
                      limit={data.sandboxLimit}
                      available={data.metrics.available}
                      asleep={s.sandbox === "asleep"}
                    />
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </>
      )}
    </Section>
  );
}

function TeamTotals({ data }: { readonly data: TeamSessions }) {
  const { totals } = data;
  const count = `${totals.sessions} ${totals.sessions === 1 ? "session" : "sessions"}`;
  const usage = totals.usage
    ? ` · CPU ${formatCpu(totals.usage.cpuCores, totals.quota?.cpuCores)} · memory ${formatMemory(
        totals.usage.memoryBytes,
        totals.quota?.memoryBytes,
      )}`
    : "";
  return (
    <p className="m-0 mb-2">
      {count}
      {usage}
      {totals.usage && totals.quota ? " of the Workspace quota" : ""}
    </p>
  );
}

function UsageCells({
  usage,
  limit,
  available,
  asleep,
}: {
  readonly usage: Usage | null;
  readonly limit: Usage | null;
  readonly available: boolean;
  readonly asleep: boolean;
}) {
  if (!usage) {
    const text = !available ? "Not available" : asleep ? "Asleep" : "Starting";
    return (
      <>
        <TableCell numeric>{text}</TableCell>
        <TableCell numeric>{text}</TableCell>
      </>
    );
  }
  return (
    <>
      <TableCell numeric>{formatCpu(usage.cpuCores, limit?.cpuCores)}</TableCell>
      <TableCell numeric>{formatMemory(usage.memoryBytes, limit?.memoryBytes)}</TableCell>
    </>
  );
}

function SiteActiveSessions() {
  const { data, failed } = usePolled<SiteSessions>(getSiteSessions);
  return (
    <Section title="Active sessions" description={DESCRIPTION}>
      {!data && failed && <LoadFailed />}
      {data && (
        <>
          <MetricsNotice status={data.metrics} guide={GUIDE_SITE} />
          <Table caption="Active sessions by Workspace" hideCaption>
            <TableHead>
              <TableRow>
                <TableHeader>Workspace</TableHeader>
                <TableHeader numeric>Awake sandboxes</TableHeader>
                <TableHeader numeric>Active runs</TableHeader>
                <TableHeader numeric>CPU</TableHeader>
                <TableHeader numeric>Memory</TableHeader>
              </TableRow>
            </TableHead>
            <TableBody>
              {data.workspaces.map((w) => (
                <TableRow key={w.id}>
                  <TableRowHeader>
                    <Link href={`/admin/site/teams#team-${w.id}`}>{w.name}</Link>
                  </TableRowHeader>
                  <TableCell numeric>{w.awakeSandboxes}</TableCell>
                  <TableCell numeric>{w.activeRuns}</TableCell>
                  <TableCell numeric>
                    {w.usage ? formatCpu(w.usage.cpuCores, w.quota?.cpuCores) : "Not available"}
                  </TableCell>
                  <TableCell numeric>
                    {w.usage
                      ? formatMemory(w.usage.memoryBytes, w.quota?.memoryBytes)
                      : "Not available"}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <NodeSummary nodes={data.nodes.items} status={data.nodes.metrics} />
        </>
      )}
    </Section>
  );
}

function NodeSummary({
  nodes,
  status,
}: {
  readonly nodes: readonly NodeUsage[];
  readonly status: MetricsStatus;
}) {
  if (!status.available) {
    return <p className="m-0 mt-2 text-console-muted">Node usage not available.</p>;
  }
  if (nodes.length === 0) return null;
  return (
    <Table caption="Nodes" className="mt-3">
      <TableHead>
        <TableRow>
          <TableHeader>Node</TableHeader>
          <TableHeader numeric>CPU</TableHeader>
          <TableHeader numeric>Memory</TableHeader>
        </TableRow>
      </TableHead>
      <TableBody>
        {nodes.map((n) => (
          <TableRow key={n.name}>
            <TableRowHeader>{n.name}</TableRowHeader>
            <TableCell numeric>{formatCpu(n.cpuCores, n.cpuAllocatableCores)}</TableCell>
            <TableCell numeric>{formatMemory(n.memoryBytes, n.memoryAllocatableBytes)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

/** The console home's active sessions: Team admins on the Workspace home, Site admins on the Site's. */
export function ActiveSessions({ kind }: { readonly kind: ConsoleKind }) {
  const access = useContext(ConsoleAccessContext);
  if (access?.console !== kind) return null;
  if (access.console === "team") {
    return access.permissions.includes("team.members.manage") ? <TeamActiveSessions /> : null;
  }
  return access.siteRole === "owner" || access.siteRole === "admin" ? <SiteActiveSessions /> : null;
}
