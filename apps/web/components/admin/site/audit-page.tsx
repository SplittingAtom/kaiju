"use client";

import Link from "next/link";
import type { ApiResult } from "../../../lib/api/client";
import { AUDIT_PII_RETENTION_HOURS, getSiteSettings } from "../../../lib/admin/api/site/settings";
import { listSiteTeams } from "../../../lib/admin/api/site/teams";
import { listUsers } from "../../../lib/admin/api/site/users";
import { consoleHref } from "../../../lib/admin/nav/registry";
import { Notice, PageHeader, Section } from "../../ui/console";
import { LogViewer } from "../audit/log-viewer";
import type { FilterOption } from "../audit/log-filters";
import { ErrorNotice } from "../error-notice";
import { useResource } from "../use-resource";
import { AuditIntegritySection } from "./audit-integrity";

/** What the filters and the list need besides the events; each part may be missing. */
interface AuditContext {
  readonly users: readonly FilterOption[] | null;
  readonly teams: readonly FilterOption[] | null;
  /** Hours the IP and user agent are kept; null when the setting could not be read. */
  readonly piiHours: number | null;
}

async function loadContext(): Promise<ApiResult<AuditContext>> {
  const [users, teams, settings] = await Promise.all([
    listUsers(),
    listSiteTeams(),
    getSiteSettings(),
  ]);
  const byLabel = (a: FilterOption, b: FilterOption) => a.label.localeCompare(b.label);
  return {
    ok: true,
    status: 200,
    data: {
      users: users.ok
        ? users.data.map((u) => ({ id: u.id, label: `${u.name} (${u.email})` })).sort(byLabel)
        : null,
      teams: teams.ok ? teams.data.map((t) => ({ id: t.id, label: t.name })).sort(byLabel) : null,
      piiHours: settings.ok
        ? (settings.data.auditPiiRetentionHours ?? AUDIT_PII_RETENTION_HOURS.default)
        : null,
    },
  };
}

const EVENTS_HEADING = "audit-events-heading";
const SITE_SCOPE = { kind: "site" } as const;

/**
 * Workspace events show only Site-safe details here (KOBE-666, KOBE-676; the server trims them,
 * `audit/site-view.ts`), and so does SIEM forwarding: the full record is the workspace's own log.
 */
export const WORKSPACE_HINT_TEXT =
  "Workspace events show only Site-safe details here, and search matches only those: nothing that points into a conversation. The full record is in each workspace's own audit log (Team console › Audit view).";

/**
 * The site-wide audit log (spec D6, D8; `GET /v1/site/audit`, site Owner and Admins): read-only,
 * in the shared log viewer (KOBE-972: search, time presets, Follow, export, permalinks), with the
 * hash chain's verification on request. The IP address and user agent are shown only until the
 * site's erasure period has passed (KOBE-17).
 */
export function SiteAuditPage() {
  const context = useResource(loadContext);
  const ctx = context.state.status === "ready" ? context.state.data : null;
  const settingsHref = `${consoleHref("site")}/settings`;

  return (
    <>
      <PageHeader
        title="Audit log"
        description="Every recorded event on the site, newest first. The log is append-only: nothing here can change it."
      />
      <AuditIntegritySection />
      <Section id={EVENTS_HEADING} title="Events">
        <p className="text-sm text-console-muted">{WORKSPACE_HINT_TEXT}</p>
        {ctx && (ctx.users === null || ctx.teams === null) && (
          <Notice tone="warn" role="status">
            <p>The list of users or teams could not be loaded, so those filters are empty.</p>
          </Notice>
        )}
        {ctx && (
          <p className="text-sm text-console-muted">
            {ctx.piiHours === null ? (
              "IP addresses and user agents are hidden: the erasure period could not be read."
            ) : (
              <>
                IP addresses and user agents are shown for {ctx.piiHours}{" "}
                {ctx.piiHours === 1 ? "hour" : "hours"} after each event and hidden here after that
                (<Link href={settingsHref}>Settings</Link>).
              </>
            )}
          </p>
        )}
        {context.state.status !== "loading" && (
          <LogViewer
            scope={SITE_SCOPE}
            actors={ctx?.users ?? []}
            teams={ctx?.teams ?? []}
            piiHours={ctx ? ctx.piiHours : null}
            onViewError={(error, view) =>
              error.status === 400 && view.action ? (
                <Notice tone="error">
                  <p>
                    No action is called <code>{view.action}</code>, or another filter is out of
                    range. Check the name: the actions are listed in docs/audit-log.md.
                  </p>
                </Notice>
              ) : (
                <ErrorNotice error={error} />
              )
            }
          />
        )}
      </Section>
    </>
  );
}
