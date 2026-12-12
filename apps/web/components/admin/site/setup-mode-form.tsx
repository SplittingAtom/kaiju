"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { putSiteSettings } from "../../../lib/admin/api/site/settings";
import { setupModeUntilText } from "../../../lib/skills/setup-mode-until";
import { Button, Checkbox, ChoiceGroup } from "../../ui/console";
import { MutationStatus } from "../error-notice";
import { useMutation } from "../use-resource";

/** The guide section these settings explain themselves with. */
export const SETUP_MODE_GUIDE = "/docs/agents/skills#quicksetup-setup-mode";

/**
 * Site console › Settings › Setup mode (KOBE-993): lets Site admins use QuickSetup on the Skills
 * page. It turns itself off after 7 days (the server does it and audits it); saving it on again
 * restarts the 7 days. Every change is audited (`quick_setup.mode_changed`).
 */
export function SetupModeForm({
  on,
  until,
  onSaved,
}: {
  readonly on: boolean;
  readonly until: string | null;
  readonly onSaved: () => void;
}) {
  const mutation = useMutation();
  const [value, setValue] = useState(on);

  async function save(next: boolean, notice: string) {
    const done = await mutation.run(
      () => putSiteSettings({ skillsSetupMode: next }),
      () => notice,
    );
    if (done) onSaved();
  }

  function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    return save(
      value,
      value
        ? "Setup mode is on. It turns itself off in 7 days."
        : "Setup mode is off. QuickSetup is closed.",
    );
  }

  return (
    <form onSubmit={onSubmit} aria-label="Setup mode">
      <ChoiceGroup legend="Setup mode" stacked className="my-4">
        <Checkbox
          label="Setup mode"
          hint="While it is on, Site admins see QuickSetup on the Skills page: a place to copy, move and remove skills between the Catalog, a Workspace and Mine in one go. Every Save counts as the Workspace admin and Site Registry approvals, and the scan still decides what can be placed. It turns itself off after 7 days."
          checked={value}
          onChange={(e) => setValue(e.target.checked)}
        />
      </ChoiceGroup>
      {on && until && (
        <p className="m-0 mb-3 text-sm">
          Setup mode is on until {setupModeUntilText(until)}.{" "}
          <Button
            type="button"
            variant="secondary"
            disabled={mutation.pending}
            onClick={() => save(true, "Setup mode restarted: it turns itself off in 7 days.")}
          >
            Restart the 7 days
          </Button>
        </p>
      )}
      <p className="m-0 mb-3 text-sm">
        <Link href={SETUP_MODE_GUIDE}>How QuickSetup works</Link>
      </p>
      <Button type="submit" variant="primary" disabled={mutation.pending || value === on}>
        Save Setup mode
      </Button>
      <MutationStatus error={mutation.error} notice={mutation.notice} />
    </form>
  );
}
