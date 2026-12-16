"use client";

import { UserMinusIcon } from "lucide-react";
import { useState, type FormEvent } from "react";
import {
  grantMemorySteward,
  listMemoryStewards,
  revokeMemorySteward,
  type MemorySteward,
} from "../../../lib/admin/api/team/memory-stewards";
import type { TeamMember } from "../../../lib/admin/api/team/members";
import { roleLabel } from "../../../lib/teams";
import {
  Button,
  EntityPanel,
  Field,
  IconButton,
  ListEmpty,
  ListSection,
  RowActions,
  Select,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableRowHeader,
  eventTrigger,
  useConfirm,
  useEntityPanel,
} from "../../ui/console";
import { ErrorNotice, PageMutationStatus } from "../error-notice";
import { DateTime, ResourceView } from "../parts";
import { useMutation, useResource } from "../use-resource";

/** The + and empty-state label, the panel's title and its submit (KOBE-998). */
const MAKE_STEWARD = "Make memory steward";

export const WORKSPACE_STEWARD_HINT =
  "Memory stewards curate this workspace's shared memory with the team admins: they add, edit, archive and pin Workspace memories. Any member can be one, whatever their role; contributors and members get no memory rights from their role. Stewards can't send memories to the Site, change memory switches or do anything else a team admin does.";

/**
 * Workspace memory stewards (KOBE-380, SM19) on the Members page: Team admins give and take the
 * grant; it goes with the membership. List first (KOBE-998, LP-B): the + by "Memory stewards (N)"
 * opens "Make memory steward" in a side panel.
 */
export function MemoryStewardsSection({
  teamId,
  members,
}: {
  readonly teamId: string;
  readonly members: readonly TeamMember[];
}) {
  const { state, reload } = useResource(() => listMemoryStewards(teamId));
  const mutation = useMutation();
  const [confirm, confirmDialog] = useConfirm();
  const [giveTo, setGiveTo] = useState("");
  const panel = useEntityPanel<never>();
  const open = (trigger: HTMLElement | null) => {
    setGiveTo("");
    mutation.clear();
    panel.create(trigger);
  };

  async function give(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const member = members.find((m) => m.userId === giveTo);
    if (!member) return;
    const done = await mutation.run(
      () => grantMemorySteward(teamId, member.userId),
      () => `${member.name} is now a memory steward.`,
    );
    if (done) {
      setGiveTo("");
      panel.close();
      reload();
    }
  }

  async function take(steward: MemorySteward, trigger: HTMLElement | null) {
    const yes = await confirm(
      {
        title: `Take memory steward from ${steward.name}?`,
        description: "They can no longer change Workspace memory. What they saved stays.",
        confirmLabel: "Take memory steward",
      },
      trigger,
    );
    if (!yes) return;
    const done = await mutation.run(
      () => revokeMemorySteward(teamId, steward.userId),
      () => `${steward.name} is no longer a memory steward.`,
    );
    if (done) reload();
  }

  return (
    <ListSection
      id="memory-stewards"
      title="Memory stewards"
      count={state.status === "ready" ? state.data.length : null}
      description={WORKSPACE_STEWARD_HINT}
      addLabel={MAKE_STEWARD}
      onAdd={open}
      addRef={panel.addRef}
    >
      <PageMutationStatus error={mutation.error} notice={mutation.notice} panelOpen={panel.open} />
      <ResourceView state={state} label="memory stewards">
        {(stewards) => {
          const holders = new Set(stewards.map((s) => s.userId));
          const roles = new Map(members.map((m) => [m.userId, m.role]));
          const candidates = members.filter((m) => !m.deactivated && !holders.has(m.userId));
          return (
            <>
              {stewards.length === 0 ? (
                <ListEmpty title="No memory stewards yet." addLabel={MAKE_STEWARD} onAdd={open} />
              ) : (
                <Table caption="Memory stewards" hideCaption>
                  <TableHead>
                    <TableRow>
                      <TableHeader>Name</TableHeader>
                      <TableHeader>Role</TableHeader>
                      <TableHeader>Since</TableHeader>
                      <TableHeader>
                        <span className="sr-only">Actions</span>
                      </TableHeader>
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {stewards.map((s) => {
                      const role = roles.get(s.userId);
                      return (
                        <TableRow key={s.userId}>
                          <TableRowHeader>{s.name}</TableRowHeader>
                          <TableCell>{role ? roleLabel(role) : ""}</TableCell>
                          <TableCell>
                            <DateTime value={s.grantedAt} />
                          </TableCell>
                          <TableCell>
                            <RowActions>
                              <IconButton
                                icon={UserMinusIcon}
                                variant="danger"
                                label={`Take memory steward from ${s.name}`}
                                disabled={mutation.pending}
                                onClick={(e) => void take(s, eventTrigger(e))}
                              />
                            </RowActions>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              )}
              <EntityPanel
                open={panel.open}
                onOpenChange={panel.onOpenChange}
                returnFocus={panel.returnFocus}
                title={MAKE_STEWARD}
                description={WORKSPACE_STEWARD_HINT}
              >
                <form
                  onSubmit={(e) => void give(e)}
                  aria-label={MAKE_STEWARD}
                  className="flex flex-col gap-3"
                >
                  <Field label="Member">
                    <Select required value={giveTo} onChange={(e) => setGiveTo(e.target.value)}>
                      <option value="">Choose a member…</option>
                      {candidates.map((m) => (
                        <option key={m.userId} value={m.userId}>
                          {m.name} ({roleLabel(m.role)})
                        </option>
                      ))}
                    </Select>
                  </Field>
                  {mutation.error && <ErrorNotice error={mutation.error} />}
                  <div>
                    <Button type="submit" variant="primary" loading={mutation.pending}>
                      {MAKE_STEWARD}
                    </Button>
                  </div>
                </form>
              </EntityPanel>
            </>
          );
        }}
      </ResourceView>
      {confirmDialog}
    </ListSection>
  );
}
