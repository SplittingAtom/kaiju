"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import type { WorkspaceDeletion } from "../../../lib/admin/api/site/team-deletion";
import { formatBytes } from "../../../lib/files/format";
import { BLOCKERS, deletionDate, deletionDateTime } from "../../../lib/workspace-deletion";
import { Notice } from "../../ui/console";

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function Heading({ children }: { readonly children: ReactNode }) {
  return <h3 className="m-0 mt-4 text-base font-semibold">{children}</h3>;
}

/** Blockers, each with a link to where it is resolved (spec §5.3). */
export function DeletionBlockers({ deletion }: { readonly deletion: WorkspaceDeletion }) {
  if (deletion.blockers.length === 0) return null;
  return (
    <Notice tone="error" role="note" title="This workspace can't be deleted now" className="mt-3">
      <ul className="m-0 mt-1 flex list-disc flex-col gap-1 pl-5">
        {deletion.blockers.map((b) => (
          <li key={b}>
            {BLOCKERS[b].text} <Link href={BLOCKERS[b].href}>{BLOCKERS[b].link}</Link>
          </li>
        ))}
      </ul>
    </Notice>
  );
}

/**
 * What the Delete dialog and the approver see before anything is written (KOBE-791, spec
 * delete-workspace §5.3): counts, blockers with links, what is kept, what Kaiju cannot delete
 * with the `kaiju backup` pointer, the people left with no workspace, and the grace period with
 * its end date. There is deliberately no option to deactivate anyone (Q5): accounts stay active.
 */
export function DeletionSummaryView({ deletion }: { readonly deletion: WorkspaceDeletion }) {
  const s = deletion.summary;
  const grace = deletion.grace;
  const days = grace?.days ?? 30;
  const shortened = grace !== undefined && grace.seconds < 86_400;
  return (
    <div data-kaiju-deletion-summary>
      <DeletionBlockers deletion={deletion} />
      {s ? (
        <>
          <Heading>What is deleted</Heading>
          <ul className="m-0 mt-1 flex list-disc flex-col gap-0.5 pl-5">
            <li>
              {plural(s.members, "member", "members")}
              {s.leftWithoutWorkspace.length > 0 &&
                ` (${s.leftWithoutWorkspace.length} in no other workspace)`}
            </li>
            <li>{plural(s.threads, "conversation", "conversations")}, Trash included</li>
            <li>{plural(s.projects, "project", "projects")}</li>
            <li>
              {plural(s.files, "file", "files")} in storage ({formatBytes(s.bytes)})
            </li>
            <li>{plural(s.agents, "agent", "agents")}</li>
            <li>{plural(s.skills, "skill", "skills")}</li>
            <li>{plural(s.schedules, "schedule", "schedules")}</li>
            <li>{plural(s.connectors, "connector", "connectors")} enabled</li>
          </ul>

          <Heading>People left with no workspace</Heading>
          {s.leftWithoutWorkspace.length === 0 ? (
            <p className="m-0 mt-1">Every member is also in another workspace.</p>
          ) : (
            <>
              <ul className="m-0 mt-1 flex list-disc flex-col gap-0.5 pl-5">
                {s.leftWithoutWorkspace.map((p) => (
                  <li key={p.id}>
                    {p.name} <span className="text-console-muted">({p.email})</span>
                  </li>
                ))}
              </ul>
              <p className="m-0 mt-1 text-sm text-console-muted">
                Their accounts stay active, with their personal memories, skills and agents. After
                the deletion they see that they are not in any team yet, until someone adds them to
                another workspace.
              </p>
            </>
          )}
        </>
      ) : null}

      <Heading>What is kept</Heading>
      <p className="m-0 mt-1">
        The audit log, legal-hold and break-glass records, site memory proposals, catalog skills
        promoted from this workspace, and a record of the deleted workspace with its totals.
      </p>

      <Heading>What Kaiju can&apos;t delete</Heading>
      <p className="m-0 mt-1">
        Backups and versioned copies in the storage bucket keep the data until they age out. Audit
        events already forwarded to another system stay there, and anything at connector or git
        hosts is not touched. For a full copy of the site before approving, run{" "}
        <code>kaiju backup</code> (<Link href="/admin/site/backup">Backup and restore</Link>).
      </p>

      <Heading>Grace period</Heading>
      <p className="m-0 mt-1">
        {deletion.state === "pending_deletion"
          ? "The workspace is"
          : "Once approved, the workspace is"}{" "}
        read-only for {shortened ? "a shortened grace period" : plural(days, "day", "days")} and is
        deleted on{" "}
        {grace ? (
          <time dateTime={grace.endsAt}>
            {shortened ? deletionDateTime(grace.endsAt) : deletionDate(grace.endsAt)}
          </time>
        ) : (
          "the end of the grace period"
        )}
        . Members can still read it and download their own data; any site admin can cancel the
        deletion until then.
      </p>
    </div>
  );
}
