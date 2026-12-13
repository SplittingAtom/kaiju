"use client";

import { useState, type FormEvent } from "react";
import {
  decideSiteHold,
  listSiteHolds,
  requestSiteHold,
  requestSiteRelease,
  type HoldDecision,
  type SiteLegalHold,
} from "../../../lib/admin/api/site/legal-hold";
import {
  Badge,
  Button,
  EntityPanel,
  Field,
  ListEmpty,
  ListSection,
  Section,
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
import { DateTime, ResourceView } from "../parts";
import { useMutation, useResource, type Mutation } from "../use-resource";
import { DECISIONS, HoldActions, HoldStatus } from "./legal-hold-parts";

/** What placing and releasing a Site-wide hold does, in the confirmation's words. */
const SITE_DONE: Partial<Record<HoldDecision, string>> = {
  approve: "The Site-wide hold is in force: Site memories and their versions are kept.",
  "release/approve": "Released: Site memory purges and version pruning may resume.",
};

/** A Site-wide hold in words, for its row's icon names: "Site memory (requested by Ivy)". */
function siteHoldName(hold: SiteLegalHold): string {
  return `Site memory (requested by ${hold.requestedBy.name})`;
}

/**
 * Site-wide legal hold (v1.3 SM28, KOBE-647; `/v1/site/site-legal-hold`) on the legal hold page:
 * holds the Site's own memory, which belongs to no team. Same two-person rule as Workspace holds.
 * List first (KOBE-997): "Request a Site-wide hold" and "Ask to release" open the side panel.
 */
export function SiteMemoryHoldSection() {
  const { state, reload } = useResource(listSiteHolds);
  const mutation = useMutation();
  const panel = useEntityPanel<SiteLegalHold>();
  const [confirm, confirmDialog] = useConfirm();

  function openRequest(trigger: EventTarget | null) {
    mutation.clear();
    panel.create(trigger);
  }

  function openRelease(hold: SiteLegalHold, trigger: HTMLElement | null) {
    mutation.clear();
    panel.edit(hold, trigger);
  }

  function done() {
    panel.close();
    reload();
  }

  async function decide(
    hold: SiteLegalHold,
    decision: HoldDecision,
    label: string,
    trigger: HTMLElement | null,
  ) {
    const { verb, done: notice, tone } = DECISIONS[decision];
    const yes = await confirm(
      { title: `${verb} the Site-wide legal hold?`, confirmLabel: label, tone },
      trigger,
    );
    if (!yes) return;
    if (
      await mutation.run(
        () => decideSiteHold(hold.id, decision),
        () => SITE_DONE[decision] ?? notice,
      )
    )
      reload();
  }

  const view = panel.view;
  const releasing = view && view.mode !== "create" ? view.item : null;

  return (
    <Section title="Site memory (Site-wide hold)">
      <p className="mt-0 max-w-3xl text-sm text-console-muted">
        A Site-wide hold keeps the Site&apos;s own memories: no Site memory or earlier version is
        deleted or pruned while it is in force, even past the versions-kept limit, and changes to a
        Site memory&apos;s kind, tags, Policy flag or as-of date record the earlier and new kind,
        Policy flag and as-of date in the site audit log, and for tags a count and a fingerprint
        (not the tags themselves). A hold above on one user also keeps the Site memories that user
        wrote; a whole-team hold doesn&apos;t cover Site memory. Placing and releasing need a second
        site admin.
      </p>
      <MutationStatus error={panel.open ? null : mutation.error} notice={mutation.notice} />
      <ResourceView state={state} label="Site-wide legal holds">
        {(data) => (
          <>
            <p>
              <Badge tone={data.active ? "running" : "neutral"}>
                {data.active ? "Site memory is held" : "Site memory is not held"}
              </Badge>
            </p>
            <ListSection
              id="site-wide-holds"
              level={3}
              className="mt-4"
              title="Site-wide holds"
              count={data.holds.length}
              addLabel="Request a Site-wide hold"
              onAdd={() => openRequest(document.activeElement)}
              addRef={panel.addRef}
            >
              {data.holds.length === 0 ? (
                <ListEmpty
                  title="No Site-wide holds yet."
                  addLabel="Request a Site-wide hold"
                  onAdd={() => openRequest(document.activeElement)}
                />
              ) : (
                <SiteHoldTable
                  holds={data.holds}
                  pending={mutation.pending}
                  onDecide={(hold, decision, label, trigger) =>
                    void decide(hold, decision, label, trigger)
                  }
                  onRelease={openRelease}
                />
              )}
            </ListSection>
            <EntityPanel
              open={panel.open}
              onOpenChange={panel.onOpenChange}
              returnFocus={panel.returnFocus}
              title={releasing ? "Ask to release the Site-wide hold" : "Request a Site-wide hold"}
              description={
                releasing
                  ? "The hold stays in force until a second site admin approves the release."
                  : "A second site admin places the hold."
              }
            >
              {releasing ? (
                <SiteReleaseForm hold={releasing} mutation={mutation} onDone={done} />
              ) : (
                <SiteRequestForm
                  soleAdmin={data.selfApprovalAllowed}
                  mutation={mutation}
                  onRequested={done}
                />
              )}
            </EntityPanel>
          </>
        )}
      </ResourceView>
      {confirmDialog}
    </Section>
  );
}

function SiteRequestForm({
  soleAdmin,
  mutation,
  onRequested,
}: {
  readonly soleAdmin: boolean;
  readonly mutation: Mutation;
  readonly onRequested: () => void;
}) {
  const [reason, setReason] = useState("");

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const done = await mutation.run(
      () => requestSiteHold(reason.trim()),
      () =>
        soleAdmin
          ? "Requested a Site-wide hold. You are the only site admin: you can place it yourself (it will be flagged)."
          : "Requested a Site-wide hold. A second site admin must place it.",
    );
    if (done) onRequested();
  }

  return (
    <form
      onSubmit={onSubmit}
      aria-label="Request a Site-wide legal hold"
      className="flex flex-col gap-3"
    >
      <Field label="Reason for the Site-wide hold">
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
          Request Site-wide hold
        </Button>
      </div>
    </form>
  );
}

function SiteReleaseForm({
  hold,
  mutation,
  onDone,
}: {
  readonly hold: SiteLegalHold;
  readonly mutation: Mutation;
  readonly onDone: () => void;
}) {
  const [reason, setReason] = useState("");

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const done = await mutation.run(
      () => requestSiteRelease(hold.id, reason.trim()),
      () => "Release requested. The hold stays in force until a second site admin approves.",
    );
    if (done) onDone();
  }

  return (
    <form
      onSubmit={onSubmit}
      aria-label="Ask to release the Site-wide hold"
      className="flex flex-col gap-3"
    >
      <Field label="Why can the Site-wide hold end?">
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

function SiteHoldTable({
  holds,
  pending,
  onDecide,
  onRelease,
}: {
  readonly holds: readonly SiteLegalHold[];
  readonly pending: boolean;
  readonly onDecide: (
    hold: SiteLegalHold,
    decision: HoldDecision,
    label: string,
    trigger: HTMLElement | null,
  ) => void;
  readonly onRelease: (hold: SiteLegalHold, trigger: HTMLElement | null) => void;
}) {
  return (
    <Table caption="Site-wide holds" hideCaption>
      <TableHead>
        <TableRow>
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
            <TableRowHeader>
              {hold.requestedBy.name}
              <br />
              <span className="text-sm font-normal text-console-muted">
                <DateTime value={hold.requestedAt} />
              </span>
            </TableRowHeader>
            <TableCell>{hold.reason}</TableCell>
            <TableCell>
              <HoldStatus hold={hold} />
            </TableCell>
            <TableCell>
              <HoldActions
                hold={hold}
                name={siteHoldName(hold)}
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
