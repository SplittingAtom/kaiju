"use client";

import { useState, type ReactNode } from "react";
import type { AuditLogEvent } from "../../../lib/admin/api/audit-log";
import { renamedNotes } from "../../../lib/admin/renamed-names";
import { copyText } from "../../../lib/clipboard";
import { Button, SidePanel } from "../../ui/console";
import { DateTime } from "../parts";
import { ViaAgentNote } from "../via-agent";
import { JsonTree } from "./json-tree";
import { RESOURCE_URI_ACTIONS, ResourceUriCheck } from "./resource-uri-check";
import { actorLabel, clientDetailsVisible } from "./event-text";
import { cleanSearch, type ViewState } from "./view-state";

/** A filter the panel can add: the view's fields it sets. */
export type FilterPatch = Partial<Pick<ViewState, "q" | "action" | "actorId" | "teamId">>;

/**
 * The detail panel of one audit event (KOBE-972, AL-1): a summary (when, who and via which agent,
 * what, which Workspace, the client while the Site may still show it), the whole event as a
 * collapsible JSON tree, Copy JSON and Copy link (the permalink), and a button beside each actor,
 * action, Workspace and target value that adds it to the filters. Client details follow the
 * erasure period exactly as the list does (KOBE-17): hidden ones are not in the JSON either.
 */
export function EventDetailPanel({
  event,
  open,
  onOpenChange,
  site,
  teamName,
  piiHours,
  renamed,
  permalink,
  onFilter,
  returnFocus,
}: {
  readonly event: AuditLogEvent | null;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** The Site log: Workspace and client rows, and the Workspace filter. */
  readonly site: boolean;
  readonly teamName: (id: string) => string;
  readonly piiHours: number | null;
  readonly renamed: Readonly<Record<string, string>> | undefined;
  readonly permalink: (event: AuditLogEvent) => string;
  readonly onFilter: (patch: FilterPatch) => void;
  readonly returnFocus?: () => HTMLElement | null;
}) {
  return (
    <SidePanel
      open={open && event !== null}
      onOpenChange={onOpenChange}
      title={event ? `Event ${event.seq}: ${event.action}` : "Event"}
      {...(returnFocus ? { returnFocus } : {})}
    >
      {event && (
        <EventDetail
          event={event}
          site={site}
          teamName={teamName}
          piiHours={piiHours}
          renamed={renamed}
          permalink={permalink(event)}
          onFilter={onFilter}
        />
      )}
    </SidePanel>
  );
}

/** A resource read's URI hash (CR-9), when the event carries a well-formed one. */
function uriHashOf(target: Readonly<Record<string, unknown>>): string | undefined {
  const hash = target.uriSha256;
  return typeof hash === "string" && /^[0-9a-f]{64}$/.test(hash) ? hash : undefined;
}

function FilterButton({
  label,
  onClick,
  children,
}: {
  readonly label: string;
  readonly onClick: () => void;
  readonly children: ReactNode;
}) {
  return (
    <Button size="sm" variant="ghost" aria-label={label} onClick={onClick}>
      {children}
    </Button>
  );
}

function EventDetail({
  event,
  site,
  teamName,
  piiHours,
  renamed,
  permalink,
  onFilter,
}: {
  readonly event: AuditLogEvent;
  readonly site: boolean;
  readonly teamName: (id: string) => string;
  readonly piiHours: number | null;
  readonly renamed: Readonly<Record<string, string>> | undefined;
  readonly permalink: string;
  readonly onFilter: (patch: FilterPatch) => void;
}) {
  const [copied, setCopied] = useState("");
  const {
    teamId,
    actor: { id: actorId },
  } = event;
  const clientShown = site && clientDetailsVisible(event.at, piiHours, Date.now());
  const shown = {
    id: event.id,
    seq: event.seq,
    at: event.at,
    teamId: event.teamId,
    actor: event.actor,
    action: event.action,
    target: event.target,
    ...(site ? { ip: clientShown ? event.ip : null } : {}),
    ...(site ? { userAgent: clientShown ? event.userAgent : null } : {}),
    ...(event.viaAgent ? { viaAgent: event.viaAgent } : {}),
  };
  const json = JSON.stringify(shown, null, 2);

  async function copy(what: "JSON" | "link", text: string) {
    try {
      await copyText(text);
      setCopied(what === "JSON" ? "Event JSON copied." : "Link to this event copied.");
    } catch {
      setCopied("Copying failed: select the text and copy it yourself.");
    }
  }

  const searchable = (path: readonly string[], value: unknown) => {
    if (path[0] !== "target" || path.length !== 2) return null;
    if (typeof value !== "string" && typeof value !== "number") return null;
    const q = cleanSearch(String(value));
    if (q === undefined) return null;
    return (
      <FilterButton label={`Search for ${q}`} onClick={() => onFilter({ q })}>
        Search
      </FilterButton>
    );
  };

  return (
    <div className="flex flex-col gap-4 text-sm">
      <dl className="m-0 grid grid-cols-[max-content_1fr] items-baseline gap-x-4 gap-y-2">
        <dt className="text-console-muted">When</dt>
        <dd className="m-0">
          <DateTime value={event.at} precise />
        </dd>
        <dt className="text-console-muted">Who</dt>
        <dd className="m-0">
          <div className="flex flex-wrap items-baseline gap-x-2">
            <span>{actorLabel(event)}</span>
            {event.actor.kind === "user" && event.actor.email && (
              <span className="text-console-muted">{event.actor.email}</span>
            )}
            {actorId !== null && event.actor.kind !== "system" && (
              <FilterButton
                label={`Filter by actor ${actorLabel(event)}`}
                onClick={() => onFilter({ actorId })}
              >
                Filter
              </FilterButton>
            )}
          </div>
          <ViaAgentNote via={event.viaAgent} />
        </dd>
        <dt className="text-console-muted">What</dt>
        <dd className="m-0 flex flex-wrap items-baseline gap-x-2">
          <code className="break-all">{event.action}</code>
          <FilterButton
            label={`Filter by action ${event.action}`}
            onClick={() => onFilter({ action: event.action })}
          >
            Filter
          </FilterButton>
        </dd>
        {site && (
          <>
            <dt className="text-console-muted">Workspace</dt>
            <dd className="m-0 flex flex-wrap items-baseline gap-x-2">
              <span>{event.teamId === null ? "Site" : teamName(event.teamId)}</span>
              {teamId !== null && (
                <FilterButton
                  label={`Filter by Workspace ${teamName(teamId)}`}
                  onClick={() => onFilter({ teamId })}
                >
                  Filter
                </FilterButton>
              )}
            </dd>
            <dt className="text-console-muted">Client</dt>
            <dd className="m-0 break-all">
              {clientShown && (event.ip !== null || event.userAgent !== null) ? (
                <>
                  {event.ip !== null && <div>{event.ip}</div>}
                  {event.userAgent !== null && (
                    <div className="text-console-muted">{event.userAgent}</div>
                  )}
                </>
              ) : (
                "Not shown"
              )}
            </dd>
          </>
        )}
      </dl>
      {renamedNotes(event.target, renamed).map((r) => (
        <p key={r.key} className="m-0 break-all text-console-muted">
          {r.value} {r.note}
        </p>
      ))}
      {RESOURCE_URI_ACTIONS.has(event.action) && uriHashOf(event.target) !== undefined && (
        <ResourceUriCheck uriSha256={uriHashOf(event.target) as string} />
      )}
      <JsonTree value={shown} label="Event as JSON" action={searchable} />
      <div className="flex flex-wrap gap-2">
        <Button size="sm" onClick={() => void copy("JSON", json)}>
          Copy JSON
        </Button>
        <Button size="sm" onClick={() => void copy("link", permalink)}>
          Copy link
        </Button>
      </div>
      <p role="status" className="m-0 min-h-5 text-console-muted">
        {copied}
      </p>
    </div>
  );
}
