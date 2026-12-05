"use client";

import type { AgentRosterRow, GalleryAgentMetrics } from "@kaiju/protocol";
import Link from "next/link";
import { useId } from "react";
import {
  editHref,
  pinLabel,
  rosterStatusLabel,
  updateAvailableLabel,
  versionInEffectLabel,
  viewHref,
} from "../../lib/agents/roster-labels";
import { formatTokens } from "../../lib/admin/usage-format";
import { cn } from "../../lib/utils";
import { Badge, FOCUS_RING, Notice, RowMenu, type RowMenuItem } from "../ui/console";
import { useTeamAccess } from "../admin/console-context";
import { DateTime } from "../admin/parts";
import { DangerousBadge } from "../admin/team/agent-builder/dangerous-badge";
import { CustomizedBadge } from "../admin/site/gallery-customization";
import { AgentIcon } from "./agent-icon";
import { ownerLabel, STATUS_TONE, VersionLink } from "./roster-parts";
import { OrbitScore } from "./usage-cells";
import type { GalleryMetricsState, useGalleryExtras } from "./use-gallery-extras";

type Extras = ReturnType<typeof useGalleryExtras>;

const PLACEHOLDER = "—";

/**
 * The Agents page's Site tab as tiles (KOBE-891): one tile per agent on the site roster, with its
 * identity, version in effect, status and Orbit score; site admins also see each gallery agent's
 * usage across every Workspace for the last 30 days. The tile's name opens the gallery editor
 * (or the agent's page) and covers the tile for a pointer; the ⋯ menu holds the row actions.
 * A list of articles in reading order, one column on narrow screens.
 */
export function SiteTiles({
  rows,
  extras,
  itemsFor,
}: {
  readonly rows: readonly AgentRosterRow[];
  readonly extras: Extras;
  readonly itemsFor: (row: AgentRosterRow) => RowMenuItem[];
}) {
  return (
    <>
      {extras.metrics?.status === "error" && (
        <Notice tone="warn">Usage across Workspaces could not be loaded.</Notice>
      )}
      <ul
        aria-label="Agents for every team"
        className="m-0 grid list-none grid-cols-1 gap-3 p-0 md:grid-cols-2 xl:grid-cols-3"
      >
        {rows.map((row) => (
          <li key={row.agentId} data-agent={row.slug} className="flex min-w-0">
            <SiteTile row={row} extras={extras} items={itemsFor(row)} />
          </li>
        ))}
      </ul>
    </>
  );
}

function SiteTile({
  row,
  extras,
  items,
}: {
  readonly row: AgentRosterRow;
  readonly extras: Extras;
  readonly items: RowMenuItem[];
}) {
  const viewerId = useTeamAccess().user.id;
  const headingId = useId();
  const update = updateAvailableLabel(row);
  const pin = pinLabel(row);
  return (
    <article
      aria-labelledby={headingId}
      className="relative flex w-full min-w-0 flex-col gap-3 rounded-lg border border-console-border bg-console-panel p-4 hover:border-console-accent"
    >
      <div className="flex items-start gap-3">
        <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-full border border-console-border text-base">
          <AgentIcon icon={row.icon} />
        </span>
        <div className="min-w-0 flex-1">
          <h3 id={headingId} className="m-0 text-base leading-snug font-semibold">
            <TileName row={row} />
          </h3>
          <div className="mt-1 flex flex-wrap items-center gap-1">
            {row.dangerous && <DangerousBadge />}
            <CustomizedBadge gallery={extras.gallery?.get(row.agentId)?.gallery} />
            <span className="text-sm text-console-muted">{ownerLabel(row)}</span>
          </div>
        </div>
        {/* Above the name's cover, so the menu opens instead of the editor. */}
        <div className="relative z-10 -mt-1 -mr-1">
          <RowMenu label={`Actions for ${row.name}`} items={items} />
        </div>
      </div>
      {row.description && (
        <p className="m-0 line-clamp-2 text-sm text-console-muted">{row.description}</p>
      )}
      <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm">
        <Fact term="Version in effect">
          <span className="relative z-10">
            <VersionLink row={row} tab="site" label={versionInEffectLabel(row, viewerId)} />
          </span>
          {pin && <span className="text-console-muted"> ({pin})</span>}
        </Fact>
        <Fact term="Status">
          <span className="inline-flex flex-wrap items-center gap-1">
            <Badge tone={STATUS_TONE[row.status]}>{rosterStatusLabel(row, "site")}</Badge>
            {update && <Badge tone="running">{update}</Badge>}
          </span>
        </Fact>
        <Fact term="Orbit score">
          <OrbitScore row={row} galleryScores={extras.scores} />
        </Fact>
      </dl>
      {row.kind === "gallery" && extras.metrics !== null && (
        <SiteUsage metrics={extras.metrics} agentId={row.agentId} />
      )}
    </article>
  );
}

/**
 * The agent's name as the tile's link: the gallery editor for those who may edit it, else the
 * read-only View, else plain text. Its `after:` box covers the tile, so a click anywhere on the
 * tile follows it, while keyboard users meet it once, in reading order.
 */
function TileName({ row }: { readonly row: AgentRosterRow }) {
  const href = row.actions.edit
    ? editHref(row)
    : row.actions.viewDefinition
      ? viewHref(row, "site")
      : null;
  if (href === null) return <>{row.name}</>;
  const hint = !row.actions.edit
    ? " (view)"
    : row.kind === "gallery"
      ? " (open the gallery editor)"
      : " (edit)";
  return (
    <Link
      href={href}
      className={cn(
        "text-inherit no-underline after:absolute after:inset-0 after:rounded-lg hover:underline",
        FOCUS_RING,
      )}
    >
      {row.name}
      <span className="sr-only">{hint}</span>
    </Link>
  );
}

function Fact({ term, children }: { readonly term: string; readonly children: React.ReactNode }) {
  return (
    <>
      <dt className="text-console-muted">{term}</dt>
      <dd className="m-0 min-w-0">{children}</dd>
    </>
  );
}

/** The gallery agent's usage across every Workspace (site admins): counts only. */
function SiteUsage({
  metrics,
  agentId,
}: {
  readonly metrics: GalleryMetricsState;
  readonly agentId: string;
}) {
  const days = metrics.status === "ready" ? metrics.windowDays : 30;
  const m = metrics.status === "ready" ? metrics.byId.get(agentId) : undefined;
  const pending = metrics.status === "loading" ? "…" : PLACEHOLDER;
  return (
    <section
      aria-label={`Usage in all Workspaces, last ${days} days`}
      className="border-t border-console-border pt-3"
    >
      <p className="m-0 mb-1 text-xs font-medium tracking-wide text-console-muted uppercase">
        {`All Workspaces, last ${days} days`}
      </p>
      <dl className="m-0 grid grid-cols-2 gap-x-3 gap-y-1 text-sm sm:grid-cols-3">
        <Metric term="Runs">{m ? m.runs.toLocaleString("en-US") : pending}</Metric>
        <Metric term="Last run">
          {m ? (
            m.lastRunAt === null ? (
              PLACEHOLDER
            ) : (
              <DateTime value={m.lastRunAt} compact />
            )
          ) : (
            pending
          )}
        </Metric>
        <Metric term="Tokens">{m ? <Tokens tokens={m.tokens} /> : pending}</Metric>
        <Metric term="Workspaces">{m ? m.workspaces.toLocaleString("en-US") : pending}</Metric>
        <Metric term="Schedules">{m ? <Schedules schedules={m.schedules} /> : pending}</Metric>
      </dl>
    </section>
  );
}

function Metric({ term, children }: { readonly term: string; readonly children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-console-muted">{term}</dt>
      <dd className="m-0 font-medium tabular-nums">{children}</dd>
    </div>
  );
}

/** "1.2M" on screen; the exact count for screen readers and as the tooltip. */
function Tokens({ tokens }: { readonly tokens: number }) {
  const exact = `${tokens.toLocaleString("en-US")} tokens`;
  return (
    <span title={exact}>
      <span aria-hidden>{formatTokens(tokens)}</span>
      <span className="sr-only">{exact}</span>
    </span>
  );
}

/** Active schedules, with the paused ones as a second number. */
function Schedules({ schedules }: { readonly schedules: GalleryAgentMetrics["schedules"] }) {
  return (
    <>
      {`${schedules.active.toLocaleString("en-US")} active`}
      {schedules.paused > 0 && (
        <span className="font-normal text-console-muted">{`, ${schedules.paused.toLocaleString("en-US")} paused`}</span>
      )}
    </>
  );
}
