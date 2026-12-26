"use client";

import Link from "next/link";
import { useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import {
  getSiteSummary,
  getTeamSummary,
  type Summary,
  type Tile,
  type TileData,
  type TileKind,
} from "../../lib/admin/api/summary";
import type { ConsoleAccess, ConsoleKind } from "../../lib/admin/nav/types";
import type { TrendRange } from "../../lib/admin/trend";
import { useVisiblePoll } from "../../lib/admin/use-visible-poll";
import { cn } from "../../lib/utils";
import { Section } from "../ui/console";
import { ConsoleAccessContext } from "./console-context";
import { TrendHeadline, TrendRangeSwitch, useTrendRange } from "./summary-trend";
import { SystemHealthTile, WorkspacesTile } from "./system-health-tile";
import { useSettleReport } from "../ui/settle-gate";

/**
 * Health and usage tiles on the console homes (KOBE-852, AO-3), below "Needs your attention" and
 * the active sessions: runs, failures, spend against budget, approvals, provider errors and top
 * skills over the last 24 hours and 7 days; on the Site home the same summed over every
 * Workspace, the top Workspaces and the system health summary. Each tile names its window and
 * links to the page with the detail. A tile that failed says so while the others show. The numeric
 * tiles lead with their total over the chosen range (7 or 30 days, KOBE-978), its change against
 * the period before and a sparkline of the days.
 */

export const SUMMARY_REFRESH_MS = 60_000;

/** Team permissions that open at least one tile (mirrors the server's checks). */
const TEAM_TILE_PERMISSIONS = [
  "team.members.manage",
  "team.audit.read",
  "team.budgets.manage",
  "team.skills.installs.manage",
];

function maySee(access: ConsoleAccess): boolean {
  if (access.console === "team") {
    return access.permissions.some((p) => TEAM_TILE_PERMISSIONS.includes(p));
  }
  return access.siteRole === "owner" || access.siteRole === "admin";
}

const TITLES: Readonly<Record<TileKind, string>> = {
  runs: "Conversations and runs",
  failures: "Failures",
  usage: "Tokens and spend",
  approvals: "Approvals",
  provider_errors: "Model provider errors",
  top_skills: "Most used skills",
  workspaces: "Top Workspaces (7 days)",
  system_health: "System health",
};

const int = (n: number) => n.toLocaleString("en-US");

export function formatTokens(n: number): string {
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e4) return `${Math.round(n / 1e3)}k`;
  return int(n);
}

export function formatUsd(n: number): string {
  if (n > 0 && n < 0.01) return "<$0.01";
  return `$${n.toFixed(2)}`;
}

/** "12% (3 of 25)"; "none" when nothing ran. */
export function rateText(failed: number | null, of: number | null): string {
  if (failed === null || of === null) return "—";
  if (of === 0) return "none";
  return `${Math.round((failed / of) * 100)}% (${int(failed)} of ${int(of)})`;
}

export function durationText(seconds: number | null): string {
  if (seconds === null) return "—";
  if (seconds < 60) return `${Math.round(seconds)} s`;
  if (seconds < 3600) return `${Math.round(seconds / 60)} min`;
  return `${(seconds / 3600).toFixed(1)} h`;
}

/** Two figures side by side: the last 24 hours and the last 7 days. */
function Windows({ rows }: { readonly rows: readonly (readonly [string, string, string])[] }) {
  return (
    <table className="mt-1 w-full border-collapse text-sm">
      <thead>
        <tr>
          <th scope="col" className="sr-only">
            Figure
          </th>
          <th scope="col" className="text-right font-normal text-console-muted">
            24 h
          </th>
          <th scope="col" className="text-right font-normal text-console-muted">
            7 d
          </th>
        </tr>
      </thead>
      <tbody>
        {rows.map(([label, day, week]) => (
          <tr key={label}>
            <th scope="row" className="py-0.5 pr-2 text-left font-normal">
              {label}
            </th>
            <td className="py-0.5 text-right tabular-nums">{day}</td>
            <td className="py-0.5 pl-2 text-right tabular-nums">{week}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function RunsBody({ d }: { readonly d: TileData["runs"] }) {
  return (
    <Windows
      rows={[
        ["Conversations", int(d.day.conversations), int(d.week.conversations)],
        ["Runs", int(d.day.runs), int(d.week.runs)],
      ]}
    />
  );
}

function FailuresBody({ d }: { readonly d: TileData["failures"] }) {
  const rows: (readonly [string, string, string])[] = [
    [
      "Failed runs",
      rateText(d.day.failedRuns, d.day.runs),
      rateText(d.week.failedRuns, d.week.runs),
    ],
  ];
  if (d.week.toolCalls !== null) {
    rows.push([
      "Failed tool calls",
      rateText(d.day.failedToolCalls, d.day.toolCalls),
      rateText(d.week.failedToolCalls, d.week.toolCalls),
    ]);
  }
  return <Windows rows={rows} />;
}

function budgetLine(b: TileData["usage"]["budget"]): string {
  if (b.monthlyUsd !== null) {
    const pct = b.monthlyUsd > 0 ? ` (${Math.round((b.monthUsd / b.monthlyUsd) * 100)}%)` : "";
    return `This month: ${formatUsd(b.monthUsd)} of ${formatUsd(b.monthlyUsd)} budget${pct}`;
  }
  if (b.monthlyTokens !== null) {
    return `This month: ${formatTokens(b.monthTokens)} of ${formatTokens(b.monthlyTokens)} tokens`;
  }
  return `This month: ${formatUsd(b.monthUsd)} (no monthly budget set)`;
}

function UsageBody({
  d,
  budgetHref,
}: {
  readonly d: TileData["usage"];
  readonly budgetHref: string;
}) {
  return (
    <>
      <Windows
        rows={[
          ["Tokens", formatTokens(d.day.tokens), formatTokens(d.week.tokens)],
          ["Spend", formatUsd(d.day.costUsd), formatUsd(d.week.costUsd)],
        ]}
      />
      <p className="m-0 mt-1 text-sm">
        {budgetLine(d.budget)} <Link href={budgetHref}>Budgets</Link>
      </p>
    </>
  );
}

function ApprovalsBody({ d }: { readonly d: TileData["approvals"] }) {
  const rows: (readonly [string, string, string])[] = [
    ["Asked", int(d.day.asked), int(d.week.asked)],
    ["Answered", int(d.day.answered), int(d.week.answered)],
  ];
  if (d.week.medianAnswerSeconds !== null || d.day.medianAnswerSeconds !== null) {
    rows.push([
      "Median answer time",
      durationText(d.day.medianAnswerSeconds),
      durationText(d.week.medianAnswerSeconds),
    ]);
  }
  return <Windows rows={rows} />;
}

function ProviderErrorsBody({ d }: { readonly d: TileData["provider_errors"] }) {
  return (
    <>
      <Windows
        rows={[
          ["Errors", rateText(d.day.errors, d.day.calls), rateText(d.week.errors, d.week.calls)],
        ]}
      />
      {d.providers.length > 0 && (
        <ul className="m-0 mt-1 list-none p-0 text-sm">
          {d.providers.map((p) => (
            <li key={p.provider}>
              {p.provider}: {int(p.day)} in 24 h, {int(p.week)} in 7 d
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function TopSkillsBody({ d }: { readonly d: TileData["top_skills"] }) {
  if (d.skills.length === 0) {
    return <p className="m-0 mt-1 text-sm text-console-muted">No skills used in 7 days.</p>;
  }
  return <Windows rows={d.skills.map((s) => [s.name, int(s.day), int(s.week)] as const)} />;
}

function TileBody({ tile, console }: { readonly tile: Tile; readonly console: ConsoleKind }) {
  if ("error" in tile) {
    return (
      <p className="m-0 mt-1 text-sm text-console-muted">
        Couldn&apos;t load this tile. It will try again in a minute.
      </p>
    );
  }
  switch (tile.kind) {
    case "runs":
      return <RunsBody d={tile.data} />;
    case "failures":
      return <FailuresBody d={tile.data} />;
    case "usage":
      return (
        <UsageBody
          d={tile.data}
          budgetHref={console === "team" ? "/admin/team/budgets" : "/admin/site/usage"}
        />
      );
    case "approvals":
      return <ApprovalsBody d={tile.data} />;
    case "provider_errors":
      return <ProviderErrorsBody d={tile.data} />;
    case "top_skills":
      return <TopSkillsBody d={tile.data} />;
    case "workspaces":
      return <WorkspacesTile d={tile.data} />;
    case "system_health":
      return <SystemHealthTile d={tile.data} />;
  }
}

function TileCard({ tile, console }: { readonly tile: Tile; readonly console: ConsoleKind }) {
  const title = TITLES[tile.kind];
  const failed = "error" in tile;
  return (
    <li
      aria-label={failed ? `${title}: couldn't load` : title}
      className="box-border min-w-0 rounded-lg border border-console-border bg-console-bg p-3"
    >
      <p className="m-0 font-medium">{title}</p>
      {!failed && "trend" in tile.data && (
        <TrendHeadline kind={tile.kind} trend={tile.data.trend} />
      )}
      <TileBody tile={tile} console={console} />
      {tile.href !== null && (
        <p className="m-0 mt-2 text-sm">
          <Link href={tile.href}>
            Details<span className="sr-only">: {title}</span>
          </Link>
        </p>
      )}
    </li>
  );
}

const KNOWN = new Set<string>(Object.keys(TITLES));

/**
 * Polls every minute while visible; keeps the last answer through a failed poll. A new range asks
 * at once, and an answer for a range no longer chosen is dropped.
 */
function useSummary(access: ConsoleAccess, days: TrendRange, ready: boolean) {
  const [data, setData] = useState<{ readonly summary: Summary; readonly days: TrendRange } | null>(
    null,
  );
  const [failed, setFailed] = useState(false);
  const pending = useRef<string | null>(null);
  const wanted = useRef("");
  const teamId = access.console === "team" ? access.team.id : null;
  const key = `${teamId ?? "site"}:${days}`;
  const refresh = useCallback(() => {
    if (!ready) return;
    wanted.current = key;
    if (pending.current === key) return;
    pending.current = key;
    (teamId === null ? getSiteSummary(days) : getTeamSummary(teamId, days))
      .then(
        (res) => {
          if (wanted.current !== key) return;
          if (res.ok) {
            setData({ summary: res.data, days });
            setFailed(false);
          } else setFailed(true);
        },
        () => {
          if (wanted.current === key) setFailed(true);
        },
      )
      .finally(() => {
        if (pending.current === key) pending.current = null;
      });
  }, [teamId, days, key, ready]);
  useVisiblePoll(refresh, SUMMARY_REFRESH_MS);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    refresh();
  }, [refresh]);
  return { data, failed };
}

function SummaryArea({ access }: { readonly access: ConsoleAccess }) {
  const [days, setDays, ready] = useTrendRange();
  const { data: answer, failed } = useSummary(access, days, ready);
  const data = answer?.summary ?? null;
  useSettleReport(data !== null || failed);
  let body: ReactNode = <p className="m-0 text-console-muted">Loading…</p>;
  // A new range is asked for at once; until its answer arrives the last one stays, dimmed.
  const switching = answer !== null && answer.days !== days;
  if (data) {
    body = (
      <ul
        aria-busy={switching}
        className={cn(
          "m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(16rem,1fr))] gap-3 p-0",
          switching && "opacity-60",
        )}
      >
        {data.tiles
          .filter((t) => KNOWN.has(t.kind))
          .map((t) => (
            <TileCard key={t.kind} tile={t} console={access.console} />
          ))}
      </ul>
    );
  } else if (failed) {
    body = (
      <p className="m-0 text-console-muted">
        Couldn&apos;t load the summary. It will try again in a minute.
      </p>
    );
  }
  return (
    <Section
      title="Health and usage"
      description="Trends by day over the range you choose, then the last 24 hours and 7 days. Refreshes every minute while this page is open."
    >
      <TrendRangeSwitch value={days} onChange={setDays} />
      {/* On the page from the start, so a change is announced when it appears. */}
      <p role="status" className="m-0 mb-2 text-sm text-console-muted">
        {switching ? `Loading ${days} days…` : ""}
      </p>
      {data?.range?.timeZoneFallback === true && (
        <p className="m-0 mb-2 text-sm text-console-muted" data-testid="trend-utc-note">
          Your browser&apos;s time zone isn&apos;t known to the server, so the days in these figures
          are UTC days.
        </p>
      )}
      {body}
    </Section>
  );
}

export function SummaryTiles({ kind }: { readonly kind: ConsoleKind }) {
  const access = useContext(ConsoleAccessContext);
  if (access?.console !== kind || !maySee(access)) return null;
  return <SummaryArea access={access} />;
}
