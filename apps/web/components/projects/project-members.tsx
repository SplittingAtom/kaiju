"use client";

import { PencilIcon, UserMinusIcon } from "lucide-react";
import { useState, type FormEvent } from "react";
import type { ApiResult } from "../../lib/api/client";
import {
  PROJECT_MEMBER_ROLES,
  type Project,
  type ProjectMember,
  type ProjectMemberRole,
} from "../../lib/projects/api";
import { isFolder, nounOf, wordedFor } from "../../lib/projects/words";
import { useTeamAccess } from "../admin/console-context";
import { ErrorNotice, PageMutationStatus } from "../admin/error-notice";
import { DateTime, ResourceView } from "../admin/parts";
import { useFocusAfterRemoval } from "../admin/use-focus-after-removal";
import { useResource } from "../admin/use-resource";
import { useProjectMutation } from "./use-project-mutation";
import {
  Button,
  EntityPanel,
  Field,
  FormRow,
  IconButton,
  ListEmpty,
  ListHeading,
  Notice,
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
} from "../ui/console";
import { savesDirectly } from "../../lib/projects/workspace";
import { useProjectsApi, useRoster } from "./use-projects";

/** Listed roles only (RV1): every workspace member who is not listed is a reader. */
const ROLES = PROJECT_MEMBER_ROLES;

/** What each role may do (PR3), shown under the list. */
const rolesNote = (project: Project) =>
  `Owners manage the project and its people; editors ${savesDirectly(project) ? "add and change" : "check out, edit and commit"} its files. Everyone else in the workspace is a reader: they browse, read history and start conversations in it.`;

/** The same for a shared folder (KOBE-1204, SF3): who edits follows its "Who can edit" setting. */
const folderNote = (project: Project): string =>
  project.editAccess === "chosen"
    ? "Owners manage the folder and its people. Owners, the editors listed here and workspace admins can change its files. Everyone else in the workspace can read it."
    : "Owners manage the folder and its people. Workspace admins, contributors and the editors listed here can change its files. Everyone else in the workspace can read it.";

/** The section's heading: focus lands here when a removal empties the list. */
const HEADING = "project-members";

/**
 * People of one project (PR3, RV1): the listed owners and editors (everyone else in the workspace
 * reads); add, re-role and remove for owners and team admins (the last owner stays,
 * `last_owner`; removing someone makes them a reader); a list for everyone else. A shared folder's
 * People tab is the same list (KOBE-1204).
 */
export function ProjectMembers({
  project,
  canManage,
}: {
  readonly project: Project;
  readonly canManage: boolean;
}) {
  const api = useProjectsApi();
  const me = useTeamAccess().user.id;
  const { state, reload } = useResource(() => api.members(project.id));
  const roster = useRoster();
  const mutation = useProjectMutation();
  const editable = canManage && project.archivedAt === null;
  const noun = nounOf(project);
  const [confirm, confirmDialog] = useConfirm();
  const focus = useFocusAfterRemoval(
    state.status === "ready" ? state.data.members.map((m) => m.userId) : null,
    HEADING,
  );

  const panel = useEntityPanel<ProjectMember>();
  const view = panel.view;
  const ready = state.status === "ready" ? state.data : null;
  const listed = new Set(ready?.members.map((m) => m.userId) ?? []);
  const candidates =
    roster.state.status === "ready" ? roster.state.data.filter((p) => !listed.has(p.userId)) : [];

  const act = async <T,>(change: () => Promise<ApiResult<T>>, notice: string) => {
    const done = await mutation.run(
      async () => wordedFor(project, await change()),
      () => notice,
    );
    if (done) reload();
    return done;
  };

  function openAdd(opener: HTMLElement | null) {
    mutation.clear();
    panel.create(opener);
  }

  function openRole(member: ProjectMember, opener: HTMLElement | null) {
    mutation.clear();
    panel.edit(member, opener);
  }

  async function remove(m: ProjectMember, index: number, trigger: HTMLElement | null) {
    const name = roster.nameOf(m.userId);
    const yes = await confirm(
      { title: `Remove ${name} from this ${noun}?`, confirmLabel: "Remove" },
      trigger,
    );
    if (!yes) return;
    const done = await act(() => api.removeMember(project.id, m.userId), `Removed ${name}.`);
    // Once the reloaded list drops the row: the next Remove, or the heading.
    if (done) focus.removed(m.userId, index);
  }

  return (
    <section aria-labelledby={HEADING} className="mt-6">
      <ListHeading
        id={HEADING}
        title="Members"
        count={ready ? ready.members.length : null}
        {...(editable ? { addLabel: "Add a member", onAdd: openAdd } : {})}
        addRef={panel.addRef}
        description={isFolder(project) ? folderNote(project) : rolesNote(project)}
      />
      <PageMutationStatus error={mutation.error} notice={mutation.notice} panelOpen={panel.open} />
      <ResourceView state={state} label="members">
        {(data) => (
          <>
            {data.members.length === 0 ? (
              <ListEmpty
                title="Nobody is listed yet."
                {...(editable ? { addLabel: "Add a member", onAdd: openAdd } : {})}
              />
            ) : (
              <div ref={focus.container}>
                <Table
                  caption={isFolder(project) ? "Folder members" : "Project members"}
                  hideCaption
                >
                  <TableHead>
                    <TableRow>
                      <TableHeader>Person</TableHeader>
                      <TableHeader>Role</TableHeader>
                      <TableHeader>Added</TableHeader>
                      {editable && (
                        <TableHeader>
                          <span className="sr-only">Actions</span>
                        </TableHeader>
                      )}
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {data.members.map((m, index) => {
                      const name = roster.nameOf(m.userId);
                      return (
                        <TableRow key={m.userId}>
                          <TableRowHeader>
                            {name}
                            {m.userId === me && " (you)"}
                          </TableRowHeader>
                          <TableCell>{m.role}</TableCell>
                          <TableCell>
                            <DateTime value={m.addedAt} />
                          </TableCell>
                          {editable && (
                            <TableCell>
                              <RowActions>
                                <IconButton
                                  icon={PencilIcon}
                                  label={`Change the role of ${name}`}
                                  disabled={mutation.pending}
                                  onClick={(e) => openRole(m, e.currentTarget)}
                                />
                                <IconButton
                                  icon={UserMinusIcon}
                                  label={`Remove ${name}`}
                                  variant="danger"
                                  data-remove=""
                                  disabled={mutation.pending}
                                  onClick={(e) => void remove(m, index, eventTrigger(e))}
                                />
                              </RowActions>
                            </TableCell>
                          )}
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            )}
            {!data.members.some((m) => m.role === "owner") && (
              <Notice tone="warn" role="note">
                <p>
                  {editable
                    ? `No owner: assign one below. Team admins manage the ${noun} meanwhile.`
                    : `No owner. Team admins manage the ${noun} meanwhile.`}
                </p>
              </Notice>
            )}
            {editable && (
              <TransferOwner
                people={roster.state.status === "ready" ? roster.state.data : []}
                owners={data.members.filter((m) => m.role === "owner").map((m) => m.userId)}
                pending={mutation.pending}
                onTransfer={(userId) =>
                  act(
                    () => api.transferOwner(project.id, userId),
                    `${roster.nameOf(userId)} owns ${project.name} now.`,
                  )
                }
              />
            )}
          </>
        )}
      </ResourceView>
      <EntityPanel
        open={panel.open}
        onOpenChange={panel.onOpenChange}
        returnFocus={panel.returnFocus}
        title={
          view?.mode === "create" || !view
            ? "Add a member"
            : `Change the role of ${roster.nameOf(view.item.userId)}`
        }
        description={
          view?.mode === "create"
            ? isFolder(project)
              ? undefined
              : "Everyone not listed reads the project."
            : undefined
        }
      >
        {view?.mode === "create" && (
          <AddMember
            candidates={candidates}
            pending={mutation.pending}
            onAdd={async (userId, role) => {
              const done = await act(
                () => api.addMember(project.id, userId, role),
                `Added ${roster.nameOf(userId)}.`,
              );
              if (done) panel.close();
            }}
          />
        )}
        {view && view.mode !== "create" && (
          <RoleForm
            key={view.item.userId}
            member={view.item}
            label={isFolder(project) ? "Folder role" : "Project role"}
            name={roster.nameOf(view.item.userId)}
            pending={mutation.pending}
            onSave={async (role) => {
              const done = await act(
                () => api.setMemberRole(project.id, view.item.userId, role),
                `${roster.nameOf(view.item.userId)} is now ${role}.`,
              );
              if (done) panel.close();
            }}
          />
        )}
        {mutation.error && <ErrorNotice error={mutation.error} />}
      </EntityPanel>
      {confirmDialog}
    </section>
  );
}

/** A listed person's role (the row's edit icon, KOBE-999). */
function RoleForm({
  member,
  label,
  name,
  pending,
  onSave,
}: {
  readonly label: string;
  readonly member: ProjectMember;
  readonly name: string;
  readonly pending: boolean;
  readonly onSave: (role: ProjectMemberRole) => Promise<void>;
}) {
  const [role, setRole] = useState(member.role);
  return (
    <form
      aria-label={`Change the role of ${name}`}
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        void onSave(role);
      }}
    >
      <Field label={label}>
        <Select value={role} onChange={(e) => setRole(e.target.value as ProjectMemberRole)}>
          {ROLES.map((r) => (
            <option key={r}>{r}</option>
          ))}
        </Select>
      </Field>
      <div>
        <Button type="submit" variant="primary" loading={pending} disabled={role === member.role}>
          Save role
        </Button>
      </div>
    </form>
  );
}

function AddMember({
  candidates,
  pending,
  onAdd,
}: {
  readonly candidates: readonly {
    readonly userId: string;
    readonly name: string;
    readonly email: string;
  }[];
  readonly pending: boolean;
  readonly onAdd: (userId: string, role: ProjectMemberRole) => Promise<unknown>;
}) {
  const [userId, setUserId] = useState("");
  const [role, setRole] = useState<ProjectMemberRole>("editor");
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (userId === "") return;
    await onAdd(userId, role);
  }
  return (
    <form
      aria-label="Add a member"
      onSubmit={(e) => void submit(e)}
      className="flex flex-col gap-3"
    >
      <div className="flex flex-col gap-3">
        <Field label="Person">
          <Select value={userId} onChange={(e) => setUserId(e.target.value)}>
            <option value="">Choose a person</option>
            {candidates.map((c) => (
              <option key={c.userId} value={c.userId}>
                {c.name} ({c.email})
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Role">
          <Select value={role} onChange={(e) => setRole(e.target.value as ProjectMemberRole)}>
            {ROLES.map((r) => (
              <option key={r}>{r}</option>
            ))}
          </Select>
        </Field>
        <div>
          <Button type="submit" variant="primary" loading={pending} disabled={userId === ""}>
            Add member
          </Button>
        </div>
      </div>
    </form>
  );
}

/**
 * Ownership transfer (PR5): the person picked becomes an owner; an owner handing over stays an
 * editor, a team admin assigning one demotes nobody. The server checks they are in the workspace.
 */
function TransferOwner({
  people,
  owners,
  pending,
  onTransfer,
}: {
  readonly people: readonly {
    readonly userId: string;
    readonly name: string;
    readonly email: string;
  }[];
  readonly owners: readonly string[];
  readonly pending: boolean;
  readonly onTransfer: (userId: string) => Promise<unknown>;
}) {
  const [userId, setUserId] = useState("");
  const candidates = people.filter((p) => !owners.includes(p.userId));
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (userId === "") return;
    await onTransfer(userId);
    setUserId("");
  }
  return (
    <form id="project-owner" aria-label="Transfer ownership" onSubmit={(e) => void submit(e)}>
      <FormRow>
        <Field
          label="New owner"
          hint="An owner who hands over stays an editor; a team admin assigning one demotes nobody."
        >
          <Select value={userId} onChange={(e) => setUserId(e.target.value)}>
            <option value="">Choose a person</option>
            {candidates.map((c) => (
              <option key={c.userId} value={c.userId}>
                {c.name} ({c.email})
              </option>
            ))}
          </Select>
        </Field>
        <Button type="submit" disabled={pending || userId === ""}>
          Transfer ownership
        </Button>
      </FormRow>
    </form>
  );
}
