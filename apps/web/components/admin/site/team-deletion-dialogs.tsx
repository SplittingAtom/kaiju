"use client";

import { useState, type FormEvent, type ReactNode } from "react";
import type { ApiResult } from "../../../lib/api/client";
import {
  approveWorkspaceDeletion,
  cancelWorkspaceDeletion,
  getWorkspaceDeletion,
  requestWorkspaceDeletion,
  type WorkspaceDeletion,
} from "../../../lib/admin/api/site/team-deletion";
import { Button, Dialog, DialogClose, Field, Notice, Textarea, TextInput } from "../../ui/console";
import { ErrorNotice } from "../error-notice";
import { DateTime, ResourceView } from "../parts";
import { useMutation, useResource } from "../use-resource";
import { DeletionSummaryView } from "./team-deletion-summary";

/** Like legal-hold reasons (the server checks the same bounds). */
export const REASON_MIN = 10;
export const REASON_MAX = 2000;

type Mutation = ReturnType<typeof useMutation>;

/** Runs one deletion step and hands back the server's new view of the deletion (null on failure). */
async function step(
  mutation: Mutation,
  change: () => Promise<ApiResult<WorkspaceDeletion>>,
): Promise<WorkspaceDeletion | null> {
  const box: { value: WorkspaceDeletion | null } = { value: null };
  const done = await mutation.run(change, (d) => {
    box.value = d;
    return null;
  });
  return done ? box.value : null;
}

interface TeamRef {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
}

interface DialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly team: TeamRef;
  readonly returnFocus?: () => HTMLElement | null;
  readonly onDone: (deletion: WorkspaceDeletion) => void;
}

function Actions({ children }: { readonly children: ReactNode }) {
  return (
    <div className="mt-4 flex flex-wrap justify-end gap-2">
      <DialogClose asChild>
        <Button>Close</Button>
      </DialogClose>
      {children}
    </div>
  );
}

/** The slug typed again as the confirmation (§5.3). */
function SlugField({
  slug,
  value,
  onChange,
}: {
  readonly slug: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
}) {
  return (
    <Field
      label="Type the workspace's slug to confirm"
      hint={
        <>
          Type <code>{slug}</code>.
        </>
      }
      required
    >
      <TextInput
        autoComplete="off"
        spellCheck={false}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </Field>
  );
}

/**
 * Delete workspace… (KOBE-791, spec delete-workspace §5.3): the summary, a required reason and the
 * slug typed as confirmation. It writes only the request; under the default rule a second site
 * admin approves. No option deactivates anyone.
 */
export function RequestDeletionDialog(props: DialogProps) {
  return (
    <Dialog
      open={props.open}
      onOpenChange={props.onOpenChange}
      title={`Delete ${props.team.name}?`}
      description="Nothing is deleted yet. Check what this workspace holds, then ask for its deletion."
      {...(props.returnFocus ? { returnFocus: props.returnFocus } : {})}
    >
      {props.open ? <RequestForm {...props} /> : null}
    </Dialog>
  );
}

function RequestForm({ team, onDone, onOpenChange }: DialogProps) {
  const { state } = useResource(() => getWorkspaceDeletion(team.id));
  const mutation = useMutation();
  const [reason, setReason] = useState("");
  const [slug, setSlug] = useState("");

  return (
    <ResourceView state={state} label="what this workspace holds">
      {(deletion) => {
        const ready =
          deletion.actions.request &&
          deletion.blockers.length === 0 &&
          reason.trim().length >= REASON_MIN &&
          slug.trim() === team.slug;
        async function submit(e: FormEvent) {
          e.preventDefault();
          if (!ready) return;
          const answer = await step(mutation, () =>
            requestWorkspaceDeletion(team.id, { reason: reason.trim(), slug: slug.trim() }),
          );
          if (answer) {
            onDone(answer);
            onOpenChange(false);
          }
        }
        return (
          <form aria-label={`Ask to delete ${team.name}`} onSubmit={(e) => void submit(e)}>
            <DeletionSummaryView deletion={deletion} />
            {deletion.request ? (
              <Notice tone="info" role="note" className="mt-3">
                A deletion of this workspace has already been requested.
              </Notice>
            ) : !deletion.actions.request ? (
              <Notice tone="info" role="note" className="mt-3">
                {deletion.rule === "owner_only"
                  ? "The site's approval rule lets only the Site owner ask to delete a workspace."
                  : "The site's approval rule doesn't let you ask to delete this workspace."}
              </Notice>
            ) : (
              <div className="mt-4 flex flex-col gap-3">
                <Field
                  label="Reason"
                  hint={`Stored with the request and in the audit log. ${REASON_MIN} to ${REASON_MAX} characters.`}
                  required
                >
                  <Textarea
                    minLength={REASON_MIN}
                    maxLength={REASON_MAX}
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                  />
                </Field>
                <SlugField slug={team.slug} value={slug} onChange={setSlug} />
              </div>
            )}
            {mutation.error ? <ErrorNotice error={mutation.error} /> : null}
            <Actions>
              {deletion.actions.request && !deletion.request ? (
                <Button type="submit" variant="danger" disabled={!ready || mutation.pending}>
                  Ask to delete
                </Button>
              ) : null}
            </Actions>
          </form>
        );
      }}
    </ResourceView>
  );
}

/**
 * Approve deletion: the same summary, recomputed, with who asked and why, and the slug typed
 * again. The Workspace then turns read-only for the grace period.
 */
export function ApproveDeletionDialog(props: DialogProps & { readonly viewerId: string }) {
  return (
    <Dialog
      open={props.open}
      onOpenChange={props.onOpenChange}
      title={`Approve the deletion of ${props.team.name}?`}
      description="On approval the workspace turns read-only at once: runs stop, schedules pause and sandboxes hibernate. It is deleted when the grace period ends."
      {...(props.returnFocus ? { returnFocus: props.returnFocus } : {})}
    >
      {props.open ? <ApproveForm {...props} /> : null}
    </Dialog>
  );
}

function ApproveForm({
  team,
  onDone,
  onOpenChange,
  viewerId,
}: DialogProps & { readonly viewerId: string }) {
  const { state } = useResource(() => getWorkspaceDeletion(team.id));
  const mutation = useMutation();
  const [slug, setSlug] = useState("");
  return (
    <ResourceView state={state} label="what this workspace holds">
      {(deletion) => {
        const request = deletion.request;
        const own = request?.requestedBy?.id === viewerId;
        // A blocker (a hold placed after the request, the last workspace) refuses the approval:
        // the summary lists it with its link, and there is nothing to type (review g163 M1).
        const allowed = deletion.actions.approve && deletion.blockers.length === 0;
        const ready = allowed && slug.trim() === team.slug;
        async function submit(e: FormEvent) {
          e.preventDefault();
          if (!ready) return;
          const answer = await step(mutation, () => approveWorkspaceDeletion(team.id, slug.trim()));
          if (answer) {
            onDone(answer);
            onOpenChange(false);
          }
        }
        return (
          <form
            aria-label={`Approve the deletion of ${team.name}`}
            onSubmit={(e) => void submit(e)}
          >
            {request ? (
              <p className="m-0">
                Asked by {request.requestedBy?.name ?? "a site admin"},{" "}
                <DateTime value={request.requestedAt} />: <q>{request.reason}</q>
              </p>
            ) : null}
            <DeletionSummaryView deletion={deletion} />
            {allowed ? (
              <div className="mt-4 flex flex-col gap-3">
                {own && deletion.rule === "two_admins" ? (
                  <Notice tone="warn" role="note">
                    You asked for this deletion. No other site admin is active, so your approval is
                    recorded as a self-approval.
                  </Notice>
                ) : null}
                <SlugField slug={team.slug} value={slug} onChange={setSlug} />
              </div>
            ) : deletion.blockers.length > 0 ? null : (
              <Notice tone="info" role="note" className="mt-3">
                The site&apos;s approval rule doesn&apos;t let you approve this deletion.
              </Notice>
            )}
            {mutation.error ? <ErrorNotice error={mutation.error} /> : null}
            <Actions>
              {allowed ? (
                <Button type="submit" variant="danger" disabled={!ready || mutation.pending}>
                  Approve deletion
                </Button>
              ) : null}
            </Actions>
          </form>
        );
      }}
    </ResourceView>
  );
}

/** Cancel deletion (any site admin, alone): a reason is required; the Workspace is active again. */
export function CancelDeletionDialog(props: DialogProps) {
  return (
    <Dialog
      open={props.open}
      onOpenChange={props.onOpenChange}
      title={`Cancel the deletion of ${props.team.name}?`}
      description="The workspace becomes active again: its paused schedules resume and sandboxes wake on next use. Invitations revoked at the approval stay revoked."
      {...(props.returnFocus ? { returnFocus: props.returnFocus } : {})}
    >
      {props.open ? <CancelForm {...props} /> : null}
    </Dialog>
  );
}

function CancelForm({ team, onDone, onOpenChange }: DialogProps) {
  const mutation = useMutation();
  const [reason, setReason] = useState("");
  const ready = reason.trim().length >= REASON_MIN;
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!ready) return;
    const answer = await step(mutation, () => cancelWorkspaceDeletion(team.id, reason.trim()));
    if (answer) {
      onDone(answer);
      onOpenChange(false);
    }
  }
  return (
    <form aria-label={`Cancel the deletion of ${team.name}`} onSubmit={(e) => void submit(e)}>
      <Field
        label="Reason"
        hint={`Kept in the audit log. ${REASON_MIN} to ${REASON_MAX} characters.`}
        required
      >
        <Textarea
          minLength={REASON_MIN}
          maxLength={REASON_MAX}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </Field>
      {mutation.error ? <ErrorNotice error={mutation.error} /> : null}
      <Actions>
        <Button type="submit" variant="primary" disabled={!ready || mutation.pending}>
          Cancel deletion
        </Button>
      </Actions>
    </form>
  );
}
