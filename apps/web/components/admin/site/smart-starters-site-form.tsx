"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { putSiteSettings } from "../../../lib/admin/api/site/settings";
import { Button, Checkbox, ChoiceGroup } from "../../ui/console";
import { MutationStatus } from "../error-notice";
import { useMutation } from "../use-resource";

/**
 * Site console › Settings › Smart Starters (KOBE-896, spec smart-starters SS2, SSD7, SSD8):
 * whether Workspaces may turn Smart Starters on. Allowed by default; each Workspace still has its
 * own switch, off by default. Not allowing them stops every Workspace's chips and refreshes at
 * once. Audited by the server (`site.settings.updated`).
 */
export function SmartStartersSiteForm({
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
      () => putSiteSettings({ smartStartersAllowed: value }),
      (saved) =>
        (saved.smartStartersAllowed ?? value)
          ? "Workspaces may now turn Smart Starters on."
          : "Smart Starters are not allowed on this site. No workspace shows them or refreshes them any more.",
    );
    if (done) onSaved();
  }

  return (
    <form onSubmit={onSubmit} aria-label="Smart Starters">
      <ChoiceGroup legend="Smart Starters" stacked className="my-4">
        <Checkbox
          label="Allow Smart Starters"
          hint="Workspace admins may turn on suggestion chips in new conversations, built from what their workspace asks for and opens most. Each workspace's switch is off until its admin turns it on, and a refresh is charged to that workspace's budget. When not allowed, no workspace shows chips or refreshes them; what is left is deleted by the nightly retention pass. Allowed by default."
          checked={value}
          onChange={(e) => setValue(e.target.checked)}
        />
      </ChoiceGroup>
      <p className="m-0 mb-3 text-sm">
        <Link href="/docs/chat/smart-starters">How Smart Starters work</Link>
      </p>
      <Button type="submit" variant="primary" disabled={mutation.pending || value === allowed}>
        Save Smart Starters
      </Button>
      <MutationStatus error={mutation.error} notice={mutation.notice} />
    </form>
  );
}
