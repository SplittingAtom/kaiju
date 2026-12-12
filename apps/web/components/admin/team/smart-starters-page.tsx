"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import {
  getSmartStartersPreview,
  putSmartStartersEnabled,
  refreshSmartStarters,
  type LastRefresh,
  type RefreshFailureReason,
  type SmartStartersPreview,
} from "../../../lib/admin/api/team/smart-starters";
import { Button, Checkbox, ChoiceGroup, Notice, PageHeader, Section } from "../../ui/console";
import { useTeamAccess } from "../console-context";
import { MutationStatus } from "../error-notice";
import { DateTime, ResourceView } from "../parts";
import { useMutation, useResource } from "../use-resource";
import { SmartStartersPreviewSections } from "./smart-starters-preview";
import { ContextStartersSection } from "./context-starters-section";

/** The guide page this console page explains itself with. */
export const SMART_STARTERS_GUIDE = "/docs/chat/smart-starters";

/**
 * Team console › Smart Starters (KOBE-896, spec docs/specs/smart-starters.md SS2, SSD1, SSD5):
 * turn the Workspace's Smart Starters on or off (only while the Site allows them), **Refresh now**
 * with the last refresh's outcome, the preview of every starter and popular resource, hiding a
 * generated suggestion and pinning starters of the admin's own wording. Workspace admins
 * (`team.models.manage`, as follow-ups: refreshes spend the Workspace's model budget). Below it,
 * the separate switch for suggestions for attachments (KOBE-1002).
 */
export function TeamSmartStartersPage() {
  const teamId = useTeamAccess().team.id;
  const { state, reload } = useResource(() => getSmartStartersPreview(teamId));
  return (
    <>
      <PageHeader
        title="Smart Starters"
        description={
          <>
            Suggestion chips in new conversations, built from what this workspace asks for and opens
            most. <Link href={SMART_STARTERS_GUIDE}>How Smart Starters work</Link>
          </>
        }
      />
      <ResourceView state={state} label="Smart Starters">
        {(preview) => (
          <>
            <SwitchForm teamId={teamId} preview={preview} onSaved={reload} />
            <RefreshSection teamId={teamId} preview={preview} onRefreshed={reload} />
            <SmartStartersPreviewSections teamId={teamId} preview={preview} onChanged={reload} />
          </>
        )}
      </ResourceView>
      <ContextStartersSection teamId={teamId} />
    </>
  );
}

const SWITCH_HINT =
  "Members see up to four chips under the message box of a new conversation: requests at least three members made in the last 30 days, reworded by the workspace's default model (never anyone's own words), and the projects, project files and connectors at least three members used. To write them, a refresh sends a few conversation titles to the provider of the workspace's default model and is charged to the workspace budget. Members can keep their own conversations out. Off by default; turning it off deletes the generated suggestions at once (your own pinned starters stay).";

function SwitchForm({
  teamId,
  preview,
  onSaved,
}: {
  readonly teamId: string;
  readonly preview: SmartStartersPreview;
  readonly onSaved: () => void;
}) {
  const mutation = useMutation();
  const saved = preview.settings.enabled;
  const [enabled, setEnabled] = useState(saved);
  // While the Site forbids them, an admin can still turn them off, never on.
  const locked = !preview.settings.siteAllowed && !saved;

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const done = await mutation.run(
      () => putSmartStartersEnabled(teamId, enabled),
      (s) =>
        s.enabled
          ? "Smart Starters are on for this workspace. Refresh now to write the first suggestions, or wait for the nightly refresh."
          : "Smart Starters are off for this workspace. The generated suggestions were deleted; your own starters stay.",
    );
    if (done) onSaved();
  }

  return (
    <form onSubmit={onSubmit} aria-label="Smart Starters switch">
      {!preview.settings.siteAllowed && (
        <Notice tone="warn" className="my-4">
          This site does not allow Smart Starters, so no chips are shown and nothing is refreshed. A
          site admin can allow them in Site console › Settings.
        </Notice>
      )}
      <ChoiceGroup legend="Smart Starters" stacked className="my-4">
        <Checkbox
          label="Show Smart Starters in new conversations"
          hint={SWITCH_HINT}
          checked={enabled}
          disabled={locked}
          onChange={(e) => setEnabled(e.target.checked)}
        />
      </ChoiceGroup>
      <Button
        type="submit"
        variant="primary"
        disabled={mutation.pending || locked || enabled === saved}
      >
        Save
      </Button>
      <MutationStatus error={mutation.error} notice={mutation.notice} />
    </form>
  );
}

/** Why a refresh wrote nothing, in the admin's words (the previous suggestions stay). */
export const REFRESH_REASONS: Readonly<Record<RefreshFailureReason, string>> = {
  inactive: "Smart Starters were off.",
  busy: "Another refresh was running.",
  no_carrier: "No active workspace admin could carry the model call.",
  no_model: "The workspace has no default model.",
  budget: "The workspace or site budget was at 80 % or more.",
  unavailable: "Server model calls are not configured on this site.",
  call_failed: "The model call failed.",
  unreadable_reply: "The model's reply could not be read.",
};

function LastRefreshLine({ last }: { readonly last: LastRefresh | null }) {
  if (last === null) return <p className="m-0">Not refreshed yet.</p>;
  const how = last.trigger === "nightly" ? "nightly refresh" : "Refresh now";
  if (last.ok) {
    return (
      <p className="m-0">
        Last refreshed <DateTime value={last.finishedAt} /> ({how}): {last.starters ?? 0}{" "}
        suggestions, {last.resources ?? 0} popular resources.
      </p>
    );
  }
  return (
    <p className="m-0">
      The last refresh, <DateTime value={last.startedAt} /> ({how}), wrote nothing:{" "}
      {last.reason ? REFRESH_REASONS[last.reason] : "it failed."} The previous suggestions stay.
    </p>
  );
}

function RefreshSection({
  teamId,
  preview,
  onRefreshed,
}: {
  readonly teamId: string;
  readonly preview: SmartStartersPreview;
  readonly onRefreshed: () => void;
}) {
  const mutation = useMutation();

  async function refresh() {
    await mutation.run(
      () => refreshSmartStarters(teamId),
      (c) =>
        `Refreshed: ${c.starters} suggestions${c.dropped > 0 ? ` (${c.dropped} dropped by the privacy check)` : ""}, ${c.resources} popular resources.`,
    );
    // A failed refresh is recorded as the last refresh too: reload either way.
    onRefreshed();
  }

  return (
    <Section
      title="Refresh"
      description="Suggestions are rewritten every night. Refresh now rewrites them at once (one model call charged to the workspace budget; at most one refresh every 5 minutes)."
    >
      <div aria-live="polite" aria-busy={mutation.pending}>
        <LastRefreshLine last={preview.lastRefresh} />
      </div>
      <div className="my-3">
        <Button
          type="button"
          variant="secondary"
          disabled={mutation.pending || !preview.settings.active}
          onClick={() => void refresh()}
        >
          {mutation.pending ? "Refreshing…" : "Refresh now"}
        </Button>
      </div>
      {!preview.settings.active && (
        <p className="m-0 text-sm text-console-muted">Turn Smart Starters on to refresh them.</p>
      )}
      <MutationStatus error={mutation.error} notice={mutation.notice} />
    </Section>
  );
}
