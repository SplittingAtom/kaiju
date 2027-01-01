"use client";

import Link from "next/link";
import { useState } from "react";
import { Trash2Icon } from "lucide-react";
import { listSkills } from "../../../../lib/admin/api/team/skills";
import {
  Badge,
  Button,
  EmptyState,
  IconButton,
  PageHeader,
  RowActions,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableRowHeader,
} from "../../../ui/console";
import { useTeamAccess } from "../../console-context";
import { SkillBackupSection } from "./skill-backup-section";
import { CatalogInstallsSection } from "./catalog-installs-section";
import { CatalogSwitchesSection } from "./catalog-switches";
import { MemberAddsSection } from "./member-adds-section";
import { TeamUsageSection } from "./team-usage-section";
import { PromotionRequestsSection } from "./promotion-requests-section";
import { DateTime, ResourceView } from "../../parts";
import { MutationStatus } from "../../error-notice";
import { useMutation, useResource } from "../../use-resource";
import { useDeleteSkill } from "./delete-skill";
import { RecentlyDeletedSection } from "./recently-deleted";

/**
 * The team's skills in the Team console (KOBE-83; admin view since KOBE-321): each opens its
 * access and reach settings; catalog installs and switches follow. Skills are written in the
 * member's Workbench (spec SK9). Workspace admins delete a skill from its row (KOBE-992) and
 * restore it under Recently deleted for 30 days.
 */
export function SkillsPage() {
  const access = useTeamAccess();
  const teamId = access.team.id;
  const canManage = access.permissions.includes("team.skills.installs.manage");
  // Delete and Restore are Workspace admins' (KOBE-992), as Archive (KOBE-996).
  const isAdmin = access.permissions.includes("team.skills.review");
  const { state, reload } = useResource(() => listSkills(teamId, "team"));
  const mutation = useMutation();
  const [askDelete, deleteDialog] = useDeleteSkill(teamId, mutation);
  // Bumped after a delete: Recently deleted loads again.
  const [deletedKey, setDeletedKey] = useState(0);
  const changed = () => {
    reload();
    setDeletedKey((k) => k + 1);
  };
  return (
    <>
      <PageHeader
        title="Skills"
        description="Team skills, their access and the agents they reach. Skills are written in the Workbench; a saved team version waits in Skill review."
        actions={
          <Button asChild variant="primary">
            <Link href="/me/skills?tab=workbench">Open the Workbench</Link>
          </Button>
        }
      />
      <ResourceView state={state} label="skills">
        {(skills) =>
          skills.length === 0 ? (
            <EmptyState title="No team skills yet." />
          ) : (
            <Table caption="Team skills">
              <TableHead>
                <TableRow>
                  <TableHeader>Skill</TableHeader>
                  <TableHeader>Latest version</TableHeader>
                  <TableHeader>Updated</TableHeader>
                  {isAdmin && (
                    <TableHeader>
                      <span className="sr-only">Actions</span>
                    </TableHeader>
                  )}
                </TableRow>
              </TableHead>
              <TableBody>
                {skills.map((s) => (
                  <TableRow key={s.id}>
                    <TableRowHeader>
                      <Link href={`/admin/team/skills/${encodeURIComponent(s.id)}`}>{s.slug}</Link>
                      {s.archivedAt && (
                        <Badge tone="neutral" className="ms-2">
                          Archived
                        </Badge>
                      )}
                      <div className="text-sm font-normal text-console-muted">{s.description}</div>
                    </TableRowHeader>
                    <TableCell>v{s.latestSemver}</TableCell>
                    <TableCell>
                      <DateTime value={s.updatedAt} />
                    </TableCell>
                    {isAdmin && (
                      <TableCell>
                        <RowActions>
                          <IconButton
                            icon={Trash2Icon}
                            variant="danger"
                            label={`Delete ${s.slug}`}
                            disabled={mutation.pending}
                            onClick={(e) => {
                              const trigger = e.currentTarget;
                              void askDelete(s, trigger).then((done) => done && changed());
                            }}
                          />
                        </RowActions>
                      </TableCell>
                    )}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )
        }
      </ResourceView>
      <MutationStatus error={mutation.error} notice={mutation.notice} />
      {deleteDialog}
      {isAdmin && (
        <RecentlyDeletedSection key={deletedKey} mutation={mutation} onRestored={reload} />
      )}
      <CatalogInstallsSection />
      {canManage && <MemberAddsSection />}
      {canManage && <TeamUsageSection />}
      <CatalogSwitchesSection />
      <PromotionRequestsSection />
      {access.permissions.includes("team.git.manage") && <SkillBackupSection />}
    </>
  );
}
