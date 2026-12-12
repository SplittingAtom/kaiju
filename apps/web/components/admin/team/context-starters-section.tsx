"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import {
  getContextStartersSettings,
  putContextStartersEnabled,
  type ContextStartersSettings,
} from "../../../lib/admin/api/team/context-starters";
import { Button, Checkbox, ChoiceGroup, Notice, Section } from "../../ui/console";
import { MutationStatus } from "../error-notice";
import { ResourceView } from "../parts";
import { useMutation, useResource } from "../use-resource";
import { CONTEXT_STARTERS_GUIDE } from "../site/context-starters-site-form";

const SWITCH_HINT =
  "When a member adds files, workspace files or connector tables to a new conversation, up to four chips under the message box suggest what to ask about them, in place of the usual starters. They appear at once from names, file types and columns, then the workspace's default model rewrites them from a small sample (about 20 rows or the first 2 KB of text), sent to that model's provider as if the member had sent it and charged to the member's own budget. Only what the member attached is read, with their own access. Members can hide the chips. On by default; independent of Smart Starters.";

/**
 * Team console › Smart Starters › Suggestions for attachments (KOBE-1002, spec smart-starters
 * §7.3, CS-4): the Workspace switch for context-aware starters, on unless turned off, only while
 * the Site allows them. Workspace admins (team.models.manage: the chips spend members' model
 * budgets). Audited by the server (`team.context_starters_changed`).
 */
export function ContextStartersSection({ teamId }: { readonly teamId: string }) {
  const { state, reload } = useResource(() => getContextStartersSettings(teamId));
  return (
    <Section
      title="Suggestions for attachments"
      description={
        <>
          Starters for the files and tables a member attaches to a new conversation.{" "}
          <Link href={CONTEXT_STARTERS_GUIDE}>How suggestions for attachments work</Link>
        </>
      }
    >
      <ResourceView state={state} label="suggestions for attachments">
        {(settings) => <SwitchForm teamId={teamId} settings={settings} onSaved={reload} />}
      </ResourceView>
    </Section>
  );
}

function SwitchForm({
  teamId,
  settings,
  onSaved,
}: {
  readonly teamId: string;
  readonly settings: ContextStartersSettings;
  readonly onSaved: () => void;
}) {
  const mutation = useMutation();
  const saved = settings.enabled;
  const [enabled, setEnabled] = useState(saved);
  // While the Site forbids them, an admin can still turn them off, never on.
  const locked = !settings.siteAllowed && !saved;

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const done = await mutation.run(
      () => putContextStartersEnabled(teamId, enabled),
      (s) =>
        s.enabled
          ? "Suggestions for attachments are on for this workspace."
          : "Suggestions for attachments are off for this workspace. Their cached suggestions were deleted.",
    );
    if (done) onSaved();
  }

  return (
    <form onSubmit={onSubmit} aria-label="Suggestions for attachments switch">
      {!settings.siteAllowed && (
        <Notice tone="warn" className="my-4">
          This site does not allow suggestions for attachments, so none are shown. A site admin can
          allow them in Site console › Settings.
        </Notice>
      )}
      <ChoiceGroup legend="Suggestions for attachments" stacked className="my-4">
        <Checkbox
          label="Suggest starters for attachments in new conversations"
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
        Save suggestions for attachments
      </Button>
      <MutationStatus error={mutation.error} notice={mutation.notice} />
    </form>
  );
}
