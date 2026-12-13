"use client";

import { ShieldMinusIcon } from "lucide-react";
import { useState, type FormEvent } from "react";
import type { ApiResult } from "../../../lib/api/client";
import {
  listSiteRoles,
  setSiteRole,
  transferOwnership,
  type SiteRoleHolder,
} from "../../../lib/admin/api/site/roles";
import { listUsers, type SiteUser } from "../../../lib/admin/api/site/users";
import { canManageSiteRoles } from "../../../lib/admin/rules";
import {
  Badge,
  Button,
  EntityPanel,
  Field,
  FormRow,
  IconButton,
  ListSection,
  PageHeader,
  RowActions,
  Section,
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
import { useSiteAccess } from "../console-context";
import { ErrorNotice, PageMutationStatus } from "../error-notice";
import { ResourceView } from "../parts";
import { useMutation, useResource } from "../use-resource";
import { SkillReviewersSection } from "./skill-reviewers-section";
import { SiteMemoryStewardsSection } from "./memory-stewards-section";

interface RolesData {
  readonly holders: readonly SiteRoleHolder[];
  readonly users: readonly SiteUser[];
}

async function loadRoles(): Promise<ApiResult<RolesData>> {
  const [holders, users] = await Promise.all([listSiteRoles(), listUsers()]);
  if (!holders.ok) return holders;
  if (!users.ok) return users;
  return { ok: true, status: 200, data: { holders: holders.data, users: users.data } };
}

/** Site roles (spec D8): read by site admins; changed only by the Owner. */
export function RolesPage() {
  const access = useSiteAccess();
  const isOwner = canManageSiteRoles(access.siteRole);
  const { state, reload } = useResource(loadRoles);
  const mutation = useMutation();
  const [confirm, confirmDialog] = useConfirm();
  const [grantTo, setGrantTo] = useState("");
  const [transferTo, setTransferTo] = useState("");
  const panel = useEntityPanel<never>();

  async function revoke(holder: SiteRoleHolder, trigger: HTMLElement | null) {
    const yes = await confirm(
      {
        title: `Revoke Admin from ${holder.name}?`,
        description: "They become a User.",
        confirmLabel: "Revoke Admin",
      },
      trigger,
    );
    if (!yes) return;
    const done = await mutation.run(
      () => setSiteRole(holder.userId, "user"),
      () => `${holder.name} is now a User.`,
    );
    if (done) reload();
  }

  async function grant(e: FormEvent<HTMLFormElement>, users: readonly SiteUser[]) {
    e.preventDefault();
    const user = users.find((u) => u.id === grantTo);
    if (!user) return;
    const done = await mutation.run(
      () => setSiteRole(user.id, "admin"),
      () => `${user.name} is now an Admin.`,
    );
    if (done) {
      setGrantTo("");
      panel.close();
      reload();
    }
  }

  async function transfer(e: FormEvent<HTMLFormElement>, users: readonly SiteUser[]) {
    e.preventDefault();
    const trigger = eventTrigger(e);
    const user = users.find((u) => u.id === transferTo);
    if (!user) return;
    const yes = await confirm(
      {
        title: `Make ${user.name} the Owner?`,
        description: "You become an Admin. Only they can undo this.",
        confirmLabel: "Transfer ownership",
      },
      trigger,
    );
    if (!yes) return;
    // Your own role changes: reload so the console reflects it.
    if (await mutation.run(() => transferOwnership(user.id))) window.location.reload();
  }

  return (
    <>
      <PageHeader
        title="Site roles"
        description={
          <>
            One Owner, any number of Admins; everyone else is a User. Site roles give no access to
            team content.
            {!isOwner && " Only the Owner grants or revokes Admin and transfers ownership."}
          </>
        }
      />
      <PageMutationStatus error={mutation.error} notice={mutation.notice} panelOpen={panel.open} />
      <ResourceView state={state} label="site roles">
        {({ holders, users }) => {
          const active = users.filter((u) => u.deactivatedAt === null);
          const candidates = active.filter((u) => u.siteRole === "user");
          const successors = active.filter((u) => u.id !== access.user.id);
          return (
            <>
              <ListSection
                id="site-role-holders"
                title="Owner and Admins"
                count={holders.length}
                {...(isOwner
                  ? {
                      addLabel: "Grant Admin",
                      addRef: panel.addRef,
                      onAdd: (opener: HTMLElement) => {
                        mutation.clear();
                        panel.create(opener);
                      },
                    }
                  : {})}
              >
                <Table caption="Owner and Admins" hideCaption>
                  <TableHead>
                    <TableRow>
                      <TableHeader>Name</TableHeader>
                      <TableHeader>Email</TableHeader>
                      <TableHeader>Role</TableHeader>
                      {isOwner && (
                        <TableHeader>
                          <span className="sr-only">Actions</span>
                        </TableHeader>
                      )}
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {holders.map((h) => (
                      <TableRow key={h.userId}>
                        <TableRowHeader>{h.name}</TableRowHeader>
                        <TableCell>{h.email}</TableCell>
                        <TableCell>
                          {h.role === "owner" ? <Badge tone="accent">Owner</Badge> : "Admin"}
                        </TableCell>
                        {isOwner && (
                          <TableCell>
                            {h.role === "admin" && (
                              <RowActions>
                                <IconButton
                                  icon={ShieldMinusIcon}
                                  variant="danger"
                                  label={`Revoke Admin from ${h.name}`}
                                  disabled={mutation.pending}
                                  onClick={(e) => void revoke(h, eventTrigger(e))}
                                />
                              </RowActions>
                            )}
                          </TableCell>
                        )}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </ListSection>
              <EntityPanel
                open={panel.open}
                onOpenChange={panel.onOpenChange}
                returnFocus={panel.returnFocus}
                title="Grant Admin"
                description="Admins run the Site console. Site roles give no access to team content."
              >
                <form
                  onSubmit={(e) => void grant(e, users)}
                  aria-label="Grant Admin"
                  className="flex flex-col gap-3"
                >
                  <Field label="User">
                    <Select required value={grantTo} onChange={(e) => setGrantTo(e.target.value)}>
                      <option value="">Choose a user…</option>
                      {candidates.map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.name} ({u.email})
                        </option>
                      ))}
                    </Select>
                  </Field>
                  {mutation.error && <ErrorNotice error={mutation.error} />}
                  <div>
                    <Button type="submit" variant="primary" loading={mutation.pending}>
                      Make Admin
                    </Button>
                  </div>
                </form>
              </EntityPanel>
              {isOwner && (
                <>
                  <Section title="Transfer ownership">
                    <form onSubmit={(e) => void transfer(e, users)} aria-label="Transfer ownership">
                      <FormRow className="mt-0">
                        <Field label="New Owner">
                          <Select
                            required
                            value={transferTo}
                            onChange={(e) => setTransferTo(e.target.value)}
                          >
                            <option value="">Choose a user…</option>
                            {successors.map((u) => (
                              <option key={u.id} value={u.id}>
                                {u.name} ({u.email})
                              </option>
                            ))}
                          </Select>
                        </Field>
                        <Button type="submit" variant="danger" disabled={mutation.pending}>
                          Transfer ownership
                        </Button>
                      </FormRow>
                    </form>
                  </Section>
                </>
              )}
            </>
          );
        }}
      </ResourceView>
      <SkillReviewersSection />
      <SiteMemoryStewardsSection />
      {confirmDialog}
    </>
  );
}
