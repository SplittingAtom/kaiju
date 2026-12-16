"use client";

import { ArchiveRestoreIcon } from "lucide-react";
import {
  listDeletedSkills,
  restoreSkill,
  type DeletedSkill,
} from "../../../../lib/admin/api/team/skills";
import {
  IconButton,
  RowActions,
  Section,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableRowHeader,
} from "../../../ui/console";
import { useTeamAccess } from "../../console-context";
import { DateTime, ResourceView } from "../../parts";
import { useResource, type Mutation } from "../../use-resource";

const NAME_TAKEN =
  "Another skill has this name now: rename or delete it first, or remove the Catalog skill of that name.";

/**
 * Recently deleted team skills (KOBE-992), Workspace admins only: those deleted in the last 30
 * days, each with Restore (it comes back archived). Restore is unavailable, with the reason, while
 * another skill holds the name (DS-1). After 30 days a skill is retired for good and leaves this
 * list (DS-2). Outcomes go to the page's `mutation`.
 */
export function RecentlyDeletedSection({
  mutation,
  onRestored,
}: {
  readonly mutation: Mutation;
  readonly onRestored: () => void;
}) {
  const teamId = useTeamAccess().team.id;
  const { state, reload } = useResource(() => listDeletedSkills(teamId));

  async function restore(skill: DeletedSkill) {
    const done = await mutation.run(
      () => restoreSkill(teamId, skill.id),
      () => `Restored ${skill.slug}, archived: open it and Unarchive it to use it again.`,
    );
    if (done) {
      reload();
      onRestored();
    }
  }

  return (
    <Section
      title="Recently deleted"
      description="Deleted skills can be restored for 30 days; they come back archived. After that they are retired for good (their versions stay in the history)."
    >
      <ResourceView state={state} label="deleted skills">
        {(skills) =>
          skills.length === 0 ? (
            <p className="text-sm text-console-muted">No skill deleted in the last 30 days.</p>
          ) : (
            <Table caption="Recently deleted skills" hideCaption>
              <TableHead>
                <TableRow>
                  <TableHeader>Skill</TableHeader>
                  <TableHeader>Deleted</TableHeader>
                  <TableHeader>Restore until</TableHeader>
                  <TableHeader>
                    <span className="sr-only">Actions</span>
                  </TableHeader>
                </TableRow>
              </TableHead>
              <TableBody>
                {skills.map((s) => (
                  <TableRow key={s.id}>
                    <TableRowHeader>
                      {s.slug}
                      {s.latestSemver && (
                        <span className="ms-2 font-normal text-console-muted">
                          v{s.latestSemver}
                        </span>
                      )}
                      <div className="text-sm font-normal text-console-muted">{s.description}</div>
                      {s.nameTaken && (
                        <div className="text-sm font-normal">
                          Can&apos;t be restored: {NAME_TAKEN}
                        </div>
                      )}
                    </TableRowHeader>
                    <TableCell>
                      <DateTime value={s.deletedAt} />
                    </TableCell>
                    <TableCell>
                      <DateTime value={s.restoreUntil} />
                    </TableCell>
                    <TableCell>
                      <RowActions>
                        <IconButton
                          icon={ArchiveRestoreIcon}
                          label={`Restore ${s.slug}`}
                          description={s.nameTaken ? NAME_TAKEN : undefined}
                          disabled={mutation.pending || s.nameTaken}
                          onClick={() => void restore(s)}
                        />
                      </RowActions>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )
        }
      </ResourceView>
    </Section>
  );
}
