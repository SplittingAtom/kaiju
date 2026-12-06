"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import {
  getSmartStartersOptOut,
  getSmartStartersSettings,
  putSmartStartersOptOut,
  type SmartStartersSettings,
} from "../../lib/admin/api/team/smart-starters";
import { useTeamAccess } from "../admin/console-context";
import { MutationStatus } from "../admin/error-notice";
import { ResourceView } from "../admin/parts";
import { useMutation, useResource } from "../admin/use-resource";
import { Button, Checkbox, ChoiceGroup, PageHeader, Section } from "../ui/console";

/**
 * My area › My settings (KOBE-896): the member's own settings in the active workspace. For now
 * one: whether their conversations count toward the workspace's Smart Starters (spec
 * smart-starters SS2, SSD6), like Allow memory a switch, on unless they turn it off; the change
 * counts from the next refresh.
 */
export function MySettingsPage() {
  const team = useTeamAccess().team;
  const { state, reload } = useResource(async () => {
    const [settings, optOut] = await Promise.all([
      getSmartStartersSettings(team.id),
      getSmartStartersOptOut(team.id),
    ]);
    if (!settings.ok) return settings;
    if (!optOut.ok) return optOut;
    return {
      ok: true as const,
      status: 200,
      data: { settings: settings.data, optedOut: optOut.data.optedOut },
    };
  });
  return (
    <>
      <PageHeader title="My settings" description={`Your own settings in ${team.name}.`} />
      <ResourceView state={state} label="your settings">
        {(data) => (
          <SmartStartersOptOutForm
            teamId={team.id}
            settings={data.settings}
            optedOut={data.optedOut}
            onSaved={reload}
          />
        )}
      </ResourceView>
    </>
  );
}

function SmartStartersOptOutForm({
  teamId,
  settings,
  optedOut,
  onSaved,
}: {
  readonly teamId: string;
  readonly settings: SmartStartersSettings;
  readonly optedOut: boolean;
  readonly onSaved: () => void;
}) {
  const mutation = useMutation();
  const [counted, setCounted] = useState(!optedOut);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const done = await mutation.run(
      () => putSmartStartersOptOut(teamId, !counted),
      (saved) =>
        saved.optedOut
          ? "Your conversations no longer count toward Smart Starters, from the next refresh (at most a day)."
          : "Your conversations count toward Smart Starters again, from the next refresh.",
    );
    if (done) onSaved();
  }

  return (
    <Section
      title="Smart Starters"
      description={
        <>
          {settings.active
            ? "Smart Starters are on in this workspace."
            : "Smart Starters are off in this workspace; this setting applies if an admin turns them on."}{" "}
          <Link href="/docs/chat/smart-starters">How Smart Starters work</Link>
        </>
      }
    >
      <form onSubmit={onSubmit} aria-label="Smart Starters">
        <ChoiceGroup legend="Smart Starters" stacked className="my-4">
          <Checkbox
            label="Use my conversations for Smart Starters"
            hint="When on, your conversations in this workspace count toward its suggestion chips: a topic becomes a suggestion only once at least three members asked about it, always reworded, never in your words, and the projects, files and connectors you use count toward popular resources. Turn it off to keep your conversations out; it takes effect at the next refresh (every night, or when an admin refreshes). You still see the chips either way."
            checked={counted}
            onChange={(e) => setCounted(e.target.checked)}
          />
        </ChoiceGroup>
        <Button
          type="submit"
          variant="primary"
          disabled={mutation.pending || counted === !optedOut}
        >
          Save
        </Button>
        <MutationStatus error={mutation.error} notice={mutation.notice} />
      </form>
    </Section>
  );
}
