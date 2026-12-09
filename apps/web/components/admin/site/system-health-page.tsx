"use client";

import { RefreshCwIcon } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import {
  getSystemHealth,
  refreshSystemHealth,
  type HealthCard,
  type HealthCheck,
  type SystemHealth,
} from "../../../lib/admin/api/site/system-health";
import type { ApiError } from "../../../lib/api/client";
import { ErrorNotice } from "../error-notice";
import { HEALTH_STATUS, StatusMark } from "../health-status";
import {
  Button,
  Notice,
  PageHeader,
  Section,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableRowHeader,
} from "../../ui/console";
import { agoText, ComputeDetails, HistoryStrip } from "./system-health-parts";

/**
 * Site console → System → System health (KOBE-931, spec docs/specs/system-health.md §3): the
 * overall status with Refresh, the five cards (each scrolls to its rows), the checklist grouped
 * by card (worst first; Not configured rows last and neutral, with their reason), each row's
 * threshold in force, its 24 h strip and where to fix it, and the Compute Details tables. Status
 * is text and an icon everywhere, never colour alone. Polls every 30 s while the tab is visible.
 */

export const POLL_MS = 30_000;

type Load =
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly error: ApiError }
  | { readonly status: "ready"; readonly data: SystemHealth };

const cardAnchor = (id: string) => `health-${id}`;

export function SystemHealthPage() {
  const [state, setState] = useState<Load>({ status: "loading" });
  const [refreshing, setRefreshing] = useState(false);
  const [message, setMessage] = useState("");
  const [now, setNow] = useState(() => Date.now());

  const load = useCallback(async () => {
    const res = await getSystemHealth().catch(() => null);
    setNow(Date.now());
    if (res?.ok) setState({ status: "ready", data: res.data });
    // A failed poll keeps the last results shown; only a first failure says so.
    else if (res)
      setState((s) => (s.status === "ready" ? s : { status: "error", error: res.error }));
  }, []);

  useEffect(() => {
    void load();
    const tick = () => {
      if (document.visibilityState === "visible") void load();
    };
    const timer = window.setInterval(tick, POLL_MS);
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [load]);

  async function refresh() {
    setRefreshing(true);
    setMessage("");
    const res = await refreshSystemHealth().catch(() => null);
    setRefreshing(false);
    setNow(Date.now());
    if (!res?.ok) {
      setMessage("Couldn't refresh. Try again.");
      return;
    }
    setState({ status: "ready", data: res.data });
    setMessage(
      res.data.refreshed === false
        ? `Checked less than ${res.data.refreshSeconds} s ago: showing the latest results.`
        : "Checked again just now.",
    );
  }

  return (
    <>
      <PageHeader
        title="System health"
        description="The health of the whole install: checks of nodes, storage, the database, Kaiju's services and security, run every minute (slow ones every 10 minutes)."
        actions={
          <Button onClick={() => void refresh()} disabled={refreshing} aria-busy={refreshing}>
            <RefreshCwIcon aria-hidden />
            Refresh
          </Button>
        }
      />
      <p role="status" aria-live="polite" className="m-0 min-h-5 text-sm">
        {message}
      </p>
      {state.status === "loading" && <p role="status">Loading system health…</p>}
      {state.status === "error" && <ErrorNotice error={state.error} />}
      {state.status === "ready" && <HealthView data={state.data} now={now} />}
    </>
  );
}

function HealthView({ data, now }: { readonly data: SystemHealth; readonly now: number }) {
  return (
    <>
      <p className="m-0 mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
        <span>
          Overall: <StatusMark status={data.status} />
        </span>
        <span className="text-sm text-console-muted">Checked {agoText(data.checkedAt, now)}</span>
      </p>
      {data.testOverride ? (
        <Notice tone="warn" title="Test threshold override in force">
          A test install's override changes the thresholds of {data.testOverride.checks.join(", ")}{" "}
          until {new Date(data.testOverride.expiresAt).toLocaleTimeString()}.
        </Notice>
      ) : null}
      <section aria-labelledby="health-summary" className="mt-4">
        <h2 id="health-summary" className="sr-only">
          Summary
        </h2>
        <ul className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(12rem,1fr))] gap-3 p-0">
          {data.cards.map((c) => (
            <CardTile key={c.id} card={c} now={now} />
          ))}
        </ul>
      </section>
      {data.cards.map((card) => (
        <CardChecks
          key={card.id}
          card={card}
          checks={data.checks.filter((c) => c.card === card.id)}
          now={now}
        />
      ))}
    </>
  );
}

function CardTile({ card, now }: { readonly card: HealthCard; readonly now: number }) {
  return (
    <li aria-label={`${card.title}: ${HEALTH_STATUS[card.status].text}`}>
      <a
        href={`#${cardAnchor(card.id)}`}
        className="kaiju-panel box-border block h-full rounded-lg border border-console-border bg-console-bg p-3 text-inherit no-underline hover:border-console-control"
      >
        <span className="block font-semibold">{card.title}</span>
        <span className="mt-1 block">
          <StatusMark status={card.status} />
        </span>
        <span className="mt-1 block text-sm">{card.summary}</span>
        <span className="mt-1 block text-xs text-console-muted">
          Checked {agoText(card.checkedAt, now)}
        </span>
      </a>
    </li>
  );
}

function CardChecks({
  card,
  checks,
  now,
}: {
  readonly card: HealthCard;
  readonly checks: readonly HealthCheck[];
  readonly now: number;
}) {
  return (
    <Section id={cardAnchor(card.id)} title={card.title}>
      <Table caption={`${card.title} checks`} hideCaption>
        <TableHead>
          <TableRow>
            <TableHeader>Status</TableHeader>
            <TableHeader>Check</TableHeader>
            <TableHeader>Found</TableHeader>
            <TableHeader>Threshold</TableHeader>
            <TableHeader>Last 24 hours</TableHeader>
            <TableHeader>What to do</TableHeader>
          </TableRow>
        </TableHead>
        <TableBody>
          {checks.map((c) => (
            <CheckRow key={c.id} check={c} now={now} />
          ))}
        </TableBody>
      </Table>
      {card.id === "compute" && <ComputeDetails />}
    </Section>
  );
}

function CheckRow({ check: c, now }: { readonly check: HealthCheck; readonly now: number }) {
  const neutral = c.status === "not_configured";
  return (
    <TableRow
      id={`check-${c.id}`}
      data-check={c.id}
      data-status={c.status}
      className={neutral ? "text-console-muted" : undefined}
    >
      <TableCell>
        <StatusMark status={c.status} />
      </TableCell>
      <TableRowHeader>{c.title}</TableRowHeader>
      <TableCell>
        {c.label}
        {c.value !== null && c.value !== c.label ? (
          <span className="block text-sm text-console-muted">Value: {c.value}</span>
        ) : null}
        <span className="block text-xs text-console-muted">
          Checked {agoText(c.checkedAt, now)}
        </span>
      </TableCell>
      <TableCell className="text-sm">{neutral ? "—" : (c.threshold ?? "—")}</TableCell>
      <TableCell>
        <HistoryStrip cells={c.history} />
      </TableCell>
      <TableCell className="text-sm">
        {c.href !== null && (
          <Link href={c.href} className="block" aria-label={`Open the page for ${c.title}`}>
            Open the page
          </Link>
        )}
        <Link href={c.docs} className="block" aria-label={`Guide: ${c.title}`}>
          Guide
        </Link>
      </TableCell>
    </TableRow>
  );
}
