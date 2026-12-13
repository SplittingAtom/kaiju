"use client";

import { useState, type FormEvent } from "react";
import type { ApiResult } from "../../../lib/api/client";
import {
  decideHold,
  listHolds,
  requestHold,
  requestRelease,
  type HoldDecision,
  type HoldList,
  type HoldScope,
  type LegalHold,
} from "../../../lib/admin/api/site/legal-hold";
import {
  listSiteTeams,
  teamRoster,
  type SiteTeam,
  type RosterMember,
} from "../../../lib/admin/api/site/teams";
import {
  Button,
  ChoiceGroup,
  EntityPanel,
  Field,
  FormRow,
  ListEmpty,
  ListSection,
  PageHeader,
  Radio,
  Select,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableRowHeader,
  Textarea,
  useConfirm,
  useEntityPanel,
} from "../../ui/console";
import { ErrorNotice, MutationStatus } from "../error-notice";
import { DECISIONS, HoldActions, HoldStatus } from "./legal-hold-parts";
import { SiteMemoryHoldSection } from "./site-memory-hold-section";
import { DateTime, ResourceView } from "../parts";
import { useMutation, useResource, type Mutation } from "../use-resource";

interface PageData extends HoldList {
  readonly teams: readonly SiteTeam[];
}

async function loadPage(): Promise<ApiResult<PageData>> {
  const [holds, teams] = await Promise.all([listHolds(), listSiteTeams()]);
  if (!holds.ok) return holds;
  if (!teams.ok) return teams;
  return { ok: true, status: 200, data: { ...holds.data, teams: teams.data } };
}

export function holdScopeLabel(hold: Pick<LegalHold, "scope" | "subject">): string {
  return hold.scope === "user" ? `Data of ${hold.subject?.name ?? "one user"}` : "Whole team";
}

/** A Workspace hold in words, for its row's icon names: "Finance (Whole team)". */
export function holdName(hold: Pick<LegalHold, "team" | "scope" | "subject">): string {
  return `${hold.team.name} (${holdScopeLabel(hold)})`;
}

/**
 * Legal hold (spec D18; `/v1/site/legal-hold`). A site admin asks to hold a team's data, or
 * one user's data in a team, with a reason; a second site admin places it (a single-admin
 * site self-approves, flagged). While in force, retention and Trash purges, offboarding volume
 * deletion and the audit log's IP erasure skip that data. Releasing needs a second admin too.
 * Holds are confidential: the held user never sees them, and team admins aren't told.
 *
 * List first (KOBE-997, LP-A): the holds with their count and a + ("Request a hold") that opens
 * the request form in the side panel; asking to release opens its reason form there too.
 */
export function LegalHoldPage() {
  const { state, reload } = useResource(loadPage);
  const mutation = useMutation();
  const panel = useEntityPanel<LegalHold>();
  const [confirm, confirmDialog] = useConfirm();

  function openRequest(trigger: EventTarget | null) {
    mutation.clear();
    panel.create(trigger);
  }

  function openRelease(hold: LegalHold, trigger: HTMLElement | null) {
    mutation.clear();
    panel.edit(hold, trigger);
  }

  function done() {
    panel.close();
    reload();
  }

  async function decide(
    hold: LegalHold,
    decision: HoldDecision,
    label: string,
    trigger: HTMLElement | null,
  ) {
    const { verb, done: notice, tone } = DECISIONS[decision];
    const yes = await confirm(
      {
        title: `${verb} the legal hold on ${hold.team.name} (${holdScopeLabel(hold)})?`,
        confirmLabel: label,
        tone,
      },
      trigger,
    );
    if (!yes) return;
    if (
      await mutation.run(
        () => decideHold(hold.id, decision),
        () => notice,
      )
    )
      reload();
  }

  const view = panel.view;
  const releasing = view && view.mode !== "create" ? view.item : null;

  return (
    <>
      <PageHeader
        title="Legal hold"
        description="A legal hold suspends every purge of a team's data, or of one user's data in a team: retention and Trash purges, deletion of an offboarded member's workspace, and the erasure of IP addresses from the audit log. Placing and releasing a hold each need a second site admin. The person held is not told, and can't see the hold."
      />
      <MutationStatus error={panel.open ? null : mutation.error} notice={mutation.notice} />
      <ResourceView state={state} label="legal holds">
        {(data) => (
          <>
            <ListSection
              id="legal-holds"
              title="Holds and requests"
              count={data.holds.length}
              addLabel="Request a hold"
              onAdd={() => openRequest(document.activeElement)}
              addRef={panel.addRef}
            >
              {data.holds.length === 0 ? (
                <ListEmpty
                  title="No legal holds yet."
                  addLabel="Request a hold"
                  onAdd={() => openRequest(document.activeElement)}
                />
              ) : (
                <HoldTable
                  holds={data.holds}
                  pending={mutation.pending}
                  onDecide={(hold, decision, label, trigger) =>
                    void decide(hold, decision, label, trigger)
                  }
                  onRelease={openRelease}
                />
              )}
              {data.selfApprovalAllowed && (
                <p className="text-sm text-console-muted">
                  You are this site&apos;s only active admin, so you can place and release holds you
                  asked for yourself. They are flagged as self-approved.
                </p>
              )}
            </ListSection>
            <EntityPanel
              open={panel.open}
              onOpenChange={panel.onOpenChange}
              returnFocus={panel.returnFocus}
              title={
                releasing ? `Ask to release the hold on ${holdName(releasing)}` : "Request a hold"
              }
              description={
                releasing
                  ? "The hold stays in force until a second site admin approves the release."
                  : "A second site admin places the hold. The person held is not told."
              }
            >
              {releasing ? (
                <ReleaseForm hold={releasing} mutation={mutation} onDone={done} />
              ) : (
                <RequestForm
                  teams={data.teams}
                  soleAdmin={data.selfApprovalAllowed}
                  mutation={mutation}
                  onRequested={done}
                />
              )}
            </EntityPanel>
          </>
        )}
      </ResourceView>
      <SiteMemoryHoldSection />
      {confirmDialog}
    </>
  );
}

function RequestForm({
  teams,
  soleAdmin,
  mutation,
  onRequested,
}: {
  readonly teams: readonly SiteTeam[];
  readonly soleAdmin: boolean;
  readonly mutation: Mutation;
  readonly onRequested: () => void;
}) {
  const [teamId, setTeamId] = useState("");
  const [scope, setScope] = useState<HoldScope>("team");
  const [userId, setUserId] = useState("");
  const [reason, setReason] = useState("");
  const [roster, setRoster] = useState<readonly RosterMember[]>([]);

  async function chooseTeam(id: string) {
    setTeamId(id);
    setUserId("");
    setRoster([]);
    if (!id) return;
    const res = await teamRoster(id);
    if (res.ok) setRoster(res.data);
  }

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const done = await mutation.run(
      () =>
        requestHold({
          teamId,
          reason: reason.trim(),
          userId: scope === "user" ? userId : undefined,
        }),
      ({ hold }) =>
        soleAdmin
          ? `Requested a hold on ${hold.team.name}. You are the only site admin: you can place it yourself (it will be flagged).`
          : `Requested a hold on ${hold.team.name}. A second site admin must place it.`,
    );
    if (done) onRequested();
  }

  return (
    <form onSubmit={onSubmit} aria-label="Request a legal hold" className="flex flex-col gap-3">
      <FormRow className="mt-0">
        <Field label="Team">
          <Select required value={teamId} onChange={(e) => void chooseTeam(e.target.value)}>
            <option value="">Choose a team…</option>
            {teams.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </Select>
        </Field>
      </FormRow>
      <ChoiceGroup legend="Scope">
        {(["team", "user"] as const).map((s) => (
          <Radio
            key={s}
            name="scope"
            value={s}
            label={s === "team" ? "Whole team" : "One user's data in this team"}
            checked={scope === s}
            onChange={() => setScope(s)}
          />
        ))}
      </ChoiceGroup>
      {scope === "user" && (
        <Field label="User">
          <Select required value={userId} onChange={(e) => setUserId(e.target.value)}>
            <option value="">Choose a member…</option>
            {roster.map((m) => (
              <option key={m.userId} value={m.userId}>
                {m.name} ({m.email})
              </option>
            ))}
          </Select>
        </Field>
      )}
      <Field label="Reason">
        <Textarea
          required
          minLength={10}
          maxLength={2000}
          rows={3}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </Field>
      {mutation.error && <ErrorNotice error={mutation.error} />}
      <div>
        <Button type="submit" variant="primary" loading={mutation.pending}>
          Request hold
        </Button>
      </div>
    </form>
  );
}

function ReleaseForm({
  hold,
  mutation,
  onDone,
}: {
  readonly hold: LegalHold;
  readonly mutation: Mutation;
  readonly onDone: () => void;
}) {
  const [reason, setReason] = useState("");

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const done = await mutation.run(
      () => requestRelease(hold.id, reason.trim()),
      () => "Release requested. The hold stays in force until a second site admin approves.",
    );
    if (done) onDone();
  }

  return (
    <form
      onSubmit={onSubmit}
      aria-label="Ask to release a legal hold"
      className="flex flex-col gap-3"
    >
      <Field label="Why can it end?">
        <Textarea
          required
          minLength={10}
          maxLength={2000}
          rows={3}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </Field>
      {mutation.error && <ErrorNotice error={mutation.error} />}
      <div>
        <Button type="submit" variant="primary" loading={mutation.pending}>
          Ask to release
        </Button>
      </div>
    </form>
  );
}

function HoldTable({
  holds,
  pending,
  onDecide,
  onRelease,
}: {
  readonly holds: readonly LegalHold[];
  readonly pending: boolean;
  readonly onDecide: (
    hold: LegalHold,
    decision: HoldDecision,
    label: string,
    trigger: HTMLElement | null,
  ) => void;
  readonly onRelease: (hold: LegalHold, trigger: HTMLElement | null) => void;
}) {
  return (
    <Table caption="Holds and requests" hideCaption>
      <TableHead>
        <TableRow>
          <TableHeader>Team</TableHeader>
          <TableHeader>Scope</TableHeader>
          <TableHeader>Requested by</TableHeader>
          <TableHeader>Reason</TableHeader>
          <TableHeader>Status</TableHeader>
          <TableHeader>
            <span className="sr-only">Actions</span>
          </TableHeader>
        </TableRow>
      </TableHead>
      <TableBody>
        {holds.map((hold) => (
          <TableRow key={hold.id}>
            <TableRowHeader>{hold.team.name}</TableRowHeader>
            <TableCell>{holdScopeLabel(hold)}</TableCell>
            <TableCell>
              {hold.requestedBy.name}
              <br />
              <span className="text-sm text-console-muted">
                <DateTime value={hold.requestedAt} />
              </span>
            </TableCell>
            <TableCell>{hold.reason}</TableCell>
            <TableCell>
              <HoldStatus hold={hold} />
            </TableCell>
            <TableCell>
              <HoldActions
                hold={hold}
                name={holdName(hold)}
                pending={pending}
                onDecide={onDecide}
                onRelease={onRelease}
              />
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
