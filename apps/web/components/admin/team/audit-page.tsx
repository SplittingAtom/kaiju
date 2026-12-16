"use client";

import { useMemo } from "react";
import type { ApiResult } from "../../../lib/api/client";
import type { AuditScope } from "../../../lib/admin/api/audit-log";
import { listTeamGrants, type TeamGrants } from "../../../lib/admin/api/team/break-glass";
import { listTeamMembers } from "../../../lib/admin/api/team/members";
import { Notice, PageHeader } from "../../ui/console";
import { LogViewer } from "../audit/log-viewer";
import type { FilterOption } from "../audit/log-filters";
import { useTeamAccess } from "../console-context";
import { ResourceView } from "../parts";
import { useResource } from "../use-resource";
import { BreakGlassBanners } from "./break-glass-page";

interface AuditContext {
  readonly grants: TeamGrants;
  /** The Workspace's members for the Actor filter; null when they could not be loaded. */
  readonly members: readonly FilterOption[] | null;
}

async function loadContext(teamId: string): Promise<ApiResult<AuditContext>> {
  const [grants, members] = await Promise.all([listTeamGrants(teamId), listTeamMembers(teamId)]);
  if (!grants.ok) return grants;
  return {
    ok: true,
    status: 200,
    data: {
      grants: grants.data,
      members: members.ok
        ? members.data
            .map((m) => ({ id: m.userId, label: `${m.name} (${m.email})` }))
            .sort((a, b) => a.label.localeCompare(b.label))
        : null,
    },
  };
}

/**
 * The Workspace's audit view (spec D6; `/v1/team/audit`): every event recorded for this
 * Workspace in the shared log viewer (KOBE-972, AL-3: the Site log's search, filters, Follow,
 * export and permalinks, without the Workspace filter), with a banner for each active break-glass
 * grant (D10). Break-glass reads appear as `governance.break_glass.read`, one per page a site
 * admin opened. The console home's tiles link here filtered (`?category=approval`, KOBE-852).
 */
export function TeamAuditPage() {
  const teamId = useTeamAccess().team.id;
  const scope = useMemo<AuditScope>(() => ({ kind: "team", teamId }), [teamId]);
  const { state } = useResource(() => loadContext(teamId));

  return (
    <>
      <PageHeader
        title="Audit view"
        description="Every recorded event in this workspace, newest first. The log is append-only: nothing here can change it."
      />
      <ResourceView state={state} label="audit view">
        {(data) => (
          <>
            <BreakGlassBanners grants={data.grants.active} />
            {data.members === null && (
              <Notice tone="warn" role="status">
                <p>The member list could not be loaded, so the Actor filter is empty.</p>
              </Notice>
            )}
            <LogViewer scope={scope} actors={data.members ?? []} teams={null} piiHours={null} />
          </>
        )}
      </ResourceView>
    </>
  );
}
