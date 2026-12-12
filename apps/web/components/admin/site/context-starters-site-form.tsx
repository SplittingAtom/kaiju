"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { putSiteSettings } from "../../../lib/admin/api/site/settings";
import { Button, Checkbox, ChoiceGroup } from "../../ui/console";
import { MutationStatus } from "../error-notice";
import { useMutation } from "../use-resource";

/** The guide section these settings explain themselves with. */
export const CONTEXT_STARTERS_GUIDE = "/docs/chat/smart-starters#suggestions-for-your-attachments";

/**
 * Site console › Settings › Suggestions for attachments (KOBE-1002, spec smart-starters §7.3,
 * CS-4): whether Workspaces may offer starters for the files and tables a member attaches to a
 * new conversation. Allowed by default; each Workspace has its own switch, on by default, and
 * members can hide them. Independent of Smart Starters. Audited by the server
 * (`site.settings.updated`).
 */
export function ContextStartersSiteForm({
  allowed,
  onSaved,
}: {
  readonly allowed: boolean;
  readonly onSaved: () => void;
}) {
  const mutation = useMutation();
  const [value, setValue] = useState(allowed);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const done = await mutation.run(
      () => putSiteSettings({ contextStartersAllowed: value }),
      (saved) =>
        (saved.contextStartersAllowed ?? value)
          ? "Workspaces may now offer suggestions for attachments."
          : "Suggestions for attachments are not allowed on this site. No workspace shows them any more.",
    );
    if (done) onSaved();
  }

  return (
    <form onSubmit={onSubmit} aria-label="Suggestions for attachments">
      <ChoiceGroup legend="Suggestions for attachments" stacked className="my-4">
        <Checkbox
          label="Allow suggestions for attachments"
          hint="When a member adds files or tables to a new conversation, the chips under the message box suggest what to ask about them: first from names and columns, then written by the workspace's default model from a small sample (about 20 rows or 2 KB of text), sent to that model's provider as if the member had sent it and charged to the member's budget. Each workspace has its own switch, on by default, and members can hide the chips. Independent of Smart Starters. Allowed by default."
          checked={value}
          onChange={(e) => setValue(e.target.checked)}
        />
      </ChoiceGroup>
      <p className="m-0 mb-3 text-sm">
        <Link href={CONTEXT_STARTERS_GUIDE}>How suggestions for attachments work</Link>
      </p>
      <Button type="submit" variant="primary" disabled={mutation.pending || value === allowed}>
        Save suggestions for attachments
      </Button>
      <MutationStatus error={mutation.error} notice={mutation.notice} />
    </form>
  );
}
