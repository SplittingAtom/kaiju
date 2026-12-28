"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import {
  getSmartStartersOptOut,
  getSmartStartersSettings,
  putSmartStartersOptOut,
  type SmartStartersSettings,
} from "../../lib/admin/api/team/smart-starters";
import {
  getContextStartersHide,
  putContextStartersHide,
  type ContextStartersHide,
} from "../../lib/admin/api/team/context-starters";
import { getRosterEmails, putRosterEmails } from "../../lib/me/roster-emails";
import { useTeamAccess } from "../admin/console-context";
import { CONTEXT_STARTERS_GUIDE } from "../admin/site/context-starters-site-form";
import { MutationStatus } from "../admin/error-notice";
import { ResourceView } from "../admin/parts";
import { useMutation, useResource } from "../admin/use-resource";
import { Button, Checkbox, ChoiceGroup, PageHeader, Section } from "../ui/console";

/**
 * My area › My settings (KOBE-896): the member's own settings in the active workspace. For now
 * one: whether their conversations count toward the workspace's Smart Starters (spec
 * smart-starters SS2, SSD6), like Allow memory a switch, on unless they turn it off; the change
 * counts from the next refresh. And whether they see suggestions for their attachments
 * (KOBE-1002, spec smart-starters §7.4: the switch that shows them again after "Hide
 * suggestions"). And, for the member everywhere (not per workspace), whether they get emails about
 * agent roster proposals and decisions (KOBE-1146); the bell notices stay either way.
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
      <ContextStartersHideSection teamId={team.id} />
      <RosterEmailsSection />
    </>
  );
}

function ContextStartersHideSection({ teamId }: { readonly teamId: string }) {
  const { state, reload } = useResource(() => getContextStartersHide(teamId));
  return (
    <ResourceView state={state} label="your suggestions setting">
      {(data) => <ContextStartersHideForm teamId={teamId} hide={data} onSaved={reload} />}
    </ResourceView>
  );
}

function RosterEmailsSection() {
  const { state, reload } = useResource(() => getRosterEmails());
  return (
    <ResourceView state={state} label="your email setting">
      {(data) => <RosterEmailsForm on={data.on} onSaved={reload} />}
    </ResourceView>
  );
}

function RosterEmailsForm({ on, onSaved }: { readonly on: boolean; readonly onSaved: () => void }) {
  const mutation = useMutation();
  const [wanted, setWanted] = useState(on);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const done = await mutation.run(
      () => putRosterEmails(wanted),
      (saved) =>
        saved.on
          ? "You get roster emails again."
          : "You no longer get roster emails; the notices in the bell stay.",
    );
    if (done) onSaved();
  }

  return (
    <Section
      title="Roster emails"
      description={
        <>
          For you in every workspace.{" "}
          <Link href="/docs/agents/agents#roster-notifications">How roster notifications work</Link>
        </>
      }
    >
      <form onSubmit={onSubmit} aria-label="Roster emails">
        <ChoiceGroup legend="Roster emails" stacked className="my-4">
          <Checkbox
            label="Email me about agent roster proposals and decisions"
            hint="When someone proposes an agent for a roster you manage, or an admin approves or declines your proposal, you also get an email. Turn it off to stop these emails; the notices in the bell stay."
            checked={wanted}
            onChange={(e) => setWanted(e.target.checked)}
          />
        </ChoiceGroup>
        <Button type="submit" variant="primary" disabled={mutation.pending || wanted === on}>
          Save roster emails
        </Button>
        <MutationStatus error={mutation.error} notice={mutation.notice} />
      </form>
    </Section>
  );
}

function ContextStartersHideForm({
  teamId,
  hide,
  onSaved,
}: {
  readonly teamId: string;
  readonly hide: ContextStartersHide;
  readonly onSaved: () => void;
}) {
  const mutation = useMutation();
  const [shown, setShown] = useState(!hide.hidden);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const done = await mutation.run(
      () => putContextStartersHide(teamId, !shown),
      (saved) =>
        saved.hidden
          ? "Suggestions for your attachments are hidden in this workspace."
          : "Suggestions for your attachments are shown again in this workspace.",
    );
    if (done) onSaved();
  }

  return (
    <Section
      title="Suggestions for attachments"
      description={
        <>
          {hide.active
            ? "Suggestions for attachments are on in this workspace."
            : "Suggestions for attachments are off in this workspace; this setting applies if an admin turns them on."}{" "}
          <Link href={CONTEXT_STARTERS_GUIDE}>How suggestions for attachments work</Link>
        </>
      }
    >
      <form onSubmit={onSubmit} aria-label="Suggestions for attachments">
        <ChoiceGroup legend="Suggestions for attachments" stacked className="my-4">
          <Checkbox
            label="Show suggestions for my attachments"
            hint="When you add files or tables to a new conversation, chips under the message box suggest what to ask about them. To write them, a small sample of what you attached (about 20 rows or the first 2 KB of text) goes to the workspace's default model, charged to your budget. Turn it off to hide them and send nothing; Hide suggestions next to the chips does the same."
            checked={shown}
            onChange={(e) => setShown(e.target.checked)}
          />
        </ChoiceGroup>
        <Button
          type="submit"
          variant="primary"
          disabled={mutation.pending || shown === !hide.hidden}
        >
          Save suggestions for attachments
        </Button>
        <MutationStatus error={mutation.error} notice={mutation.notice} />
      </form>
    </Section>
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
