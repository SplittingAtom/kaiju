"use client";

import {
  BotIcon,
  BrainIcon,
  CalendarOffIcon,
  CircleCheckIcon,
  FileCheckIcon,
  GaugeIcon,
  GlobeIcon,
  HeartPulseIcon,
  InboxIcon,
  KeyRoundIcon,
  PlugZapIcon,
  ScaleIcon,
  ServerCrashIcon,
  TrashIcon,
  UploadIcon,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import { useCallback, useContext, useEffect, useState } from "react";
import {
  getSiteAttention,
  getTeamAttention,
  type AttentionQueue,
} from "../../lib/admin/api/attention";
import type { ConsoleAccess, ConsoleKind } from "../../lib/admin/nav/types";
import { Section } from "../ui/console";
import { ConsoleAccessContext } from "./console-context";
import { useSettleReport } from "../ui/settle-gate";

/** How often the counts refresh while the page is open (also on window focus). */
export const ATTENTION_REFRESH_MS = 60_000;

interface QueueText {
  readonly label: string;
  readonly icon: LucideIcon;
  /** Where to look when no page shows the detail (the queue comes without a link). */
  readonly where?: string;
}

/**
 * What each queue is called on the card. Kinds come from the server (KOBE-850); an unknown kind
 * (a newer server) shows as "Other items".
 */
const QUEUES: Readonly<Record<string, QueueText>> = {
  // Workspace console
  skill_reviews: { label: "Skill versions to review", icon: FileCheckIcon },
  skill_promotions: { label: "Skills to promote to the Site", icon: UploadIcon },
  memory_proposals: { label: "Memory proposals", icon: BrainIcon },
  site_memory_confirmations: { label: "Memories to confirm for the Site", icon: BrainIcon },
  agent_roster_proposals: { label: "Agents proposed for the roster", icon: BotIcon },
  connectors_failing: {
    label: "Connectors failing their check",
    icon: PlugZapIcon,
    where: "Site admins see which ones, and fix them, on the Site console's Connectors page.",
  },
  budgets_over_warning: { label: "Budgets past the warning", icon: GaugeIcon },
  schedules_paused: { label: "Schedules paused by Kaiju", icon: CalendarOffIcon },
  // Both consoles (each counts its own scope)
  egress_requests: { label: "Internet access requests", icon: GlobeIcon },
  // Site console
  registry_reviews: { label: "Skill Registry submissions to review", icon: FileCheckIcon },
  site_memory_proposals: { label: "Site memory proposals", icon: BrainIcon },
  break_glass_requests: { label: "Break-glass requests", icon: KeyRoundIcon },
  portable_break_glass_requests: {
    label: "Portable memory break-glass requests",
    icon: KeyRoundIcon,
  },
  legal_hold_requests: { label: "Legal holds to approve", icon: ScaleIcon },
  connector_templates_drifted: { label: "MCP App templates to approve", icon: PlugZapIcon },
  // KOBE-1018: skills connectors ship, new or changed, waiting for a Site admin's review.
  connector_skills_review: { label: "Connector skills to review", icon: PlugZapIcon },
  // KOBE-1026: connector prompts, new or changed, waiting for a Site admin's review.
  connector_prompts_review: { label: "Connector prompts to review", icon: PlugZapIcon },
  // KOBE-1122: connector resource templates, new or changed, waiting for a Site admin's review.
  connector_resource_templates_review: {
    label: "Connector resource templates to review",
    icon: PlugZapIcon,
  },
  budget_over_warning: { label: "Site budget past the warning", icon: GaugeIcon },
  // KOBE-931: red rows on the System health page; the age is how long the oldest has been red.
  system_health_problems: { label: "System health problems", icon: HeartPulseIcon },
  team_reconcile_failed: {
    label: "Team namespaces that failed to reconcile",
    icon: ServerCrashIcon,
    where: "Since the time shown; the server log names the namespaces and the errors.",
  },
  // KOBE-788..799: the Site queue of Workspace deletion requests, once the server counts it.
  workspace_deletion_requests: { label: "Workspace deletion requests", icon: TrashIcon },
};

const OTHER: QueueText = { label: "Other items", icon: InboxIcon };

/** Team permissions that open at least one Workspace queue (mirrors the server's checks). */
const TEAM_QUEUE_PERMISSIONS = [
  "team.skills.review",
  "team.memory.curate",
  "team.memory.site_proposals.confirm",
  "team.egress.manage",
  "team.agents.manage",
  "team.connectors.manage",
  "team.budgets.manage",
  "team.schedules.pause",
];

/** Whether the caller may act on any queue of this console (else no area, no request). */
function mayAttend(access: ConsoleAccess): boolean {
  if (access.console === "team") {
    return access.permissions.some((p) => TEAM_QUEUE_PERMISSIONS.includes(p));
  }
  if (access.siteRole === "owner" || access.siteRole === "admin") return true;
  return (access.grants ?? []).some((g) => g === "skill_reviewer" || g === "memory_steward");
}

/** "just now", "5 min", "3 h", "3 d": how long the oldest item has waited; null if unreadable. */
export function ageText(oldestAt: string, now: number = Date.now()): string | null {
  const at = Date.parse(oldestAt);
  if (Number.isNaN(at)) return null;
  const minutes = Math.max(0, Math.floor((now - at) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h`;
  return `${Math.floor(hours / 24)} d`;
}

type Load =
  | { readonly status: "loading" }
  | { readonly status: "error" }
  | { readonly status: "ready"; readonly queues: readonly AttentionQueue[] };

function useAttention(access: ConsoleAccess): Load {
  const [state, setState] = useState<Load>({ status: "loading" });
  const teamId = access.console === "team" ? access.team.id : null;
  const load = useCallback(
    () => (teamId === null ? getSiteAttention() : getTeamAttention(teamId)),
    [teamId],
  );

  useEffect(() => {
    let current = true;
    const refresh = () => {
      load().then(
        (res) => {
          if (!current) return;
          // A failed refresh keeps the last counts shown; only a first failure says so.
          if (res.ok) setState({ status: "ready", queues: res.data.queues });
          else setState((s) => (s.status === "ready" ? s : { status: "error" }));
        },
        () => {
          if (current) setState((s) => (s.status === "ready" ? s : { status: "error" }));
        },
      );
    };
    refresh();
    const timer = setInterval(refresh, ATTENTION_REFRESH_MS);
    window.addEventListener("focus", refresh);
    return () => {
      current = false;
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [load]);

  return state;
}

/**
 * "Needs your attention" at the top of a console home (KOBE-850, AO-1): a card per non-empty
 * queue the caller may act on, with its count, the age of the oldest item and a link to the page
 * that handles it; "All clear" when nothing waits. Counts are text, never colour alone.
 */
export function ConsoleAttention({ kind }: { readonly kind: ConsoleKind }) {
  const access = useContext(ConsoleAccessContext);
  if (access?.console !== kind || !mayAttend(access)) return null;
  return <AttentionArea access={access} />;
}

function AttentionArea({ access }: { readonly access: ConsoleAccess }) {
  const state = useAttention(access);
  useSettleReport(state.status !== "loading");
  return (
    <Section title="Needs your attention">
      {state.status === "loading" && <p className="m-0 text-console-muted">Checking…</p>}
      {state.status === "error" && (
        <p className="m-0 text-console-muted">
          Couldn&apos;t load what needs attention. It will try again in a minute.
        </p>
      )}
      {state.status === "ready" && <AttentionCards queues={state.queues} />}
    </Section>
  );
}

function AttentionCards({ queues }: { readonly queues: readonly AttentionQueue[] }) {
  const waiting = queues.filter((q) => q.error === true || (q.count ?? 0) > 0);
  if (waiting.length === 0) {
    return (
      <p className="m-0 flex items-center gap-2">
        <CircleCheckIcon aria-hidden className="size-4 text-console-muted" />
        All clear: nothing is waiting for you.
      </p>
    );
  }
  return (
    <ul className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(15rem,1fr))] gap-3 p-0">
      {waiting.map((q) => (
        <AttentionCard key={q.kind} queue={q} />
      ))}
    </ul>
  );
}

function AttentionCard({ queue }: { readonly queue: AttentionQueue }) {
  const text = QUEUES[queue.kind] ?? OTHER;
  const Icon = text.icon;
  const failed = queue.error === true || queue.count === null;
  const age = failed || queue.oldestAt === null ? null : ageText(queue.oldestAt);
  return (
    <li
      aria-label={failed ? `${text.label}: couldn't load` : `${text.label}: ${queue.count}`}
      className="box-border flex items-start gap-3 rounded-lg border border-console-border bg-console-bg p-3"
    >
      <Icon aria-hidden className="mt-0.5 size-5 shrink-0" />
      <div className="min-w-0">
        {failed ? (
          <>
            <p className="m-0">{text.label}</p>
            <p className="m-0 mt-1 text-sm text-console-muted">
              Couldn&apos;t load this count. It will try again in a minute.
            </p>
          </>
        ) : (
          <p className="m-0">
            <span className="text-lg font-semibold">{queue.count}</span> {text.label}
          </p>
        )}
        {age !== null && (
          <p className="m-0 mt-1 text-sm text-console-muted">
            {age === "just now" ? "oldest just now" : `oldest ${age} ago`}
          </p>
        )}
        {queue.href === null ? (
          text.where !== undefined && (
            <p className="m-0 mt-1 text-sm text-console-muted">{text.where}</p>
          )
        ) : (
          <p className="m-0 mt-1">
            <Link href={queue.href} className="font-medium">
              {queue.category === "approval" ? "Review" : "Open"}
              <span className="sr-only">: {text.label}</span>
            </Link>
          </p>
        )}
      </div>
    </li>
  );
}
