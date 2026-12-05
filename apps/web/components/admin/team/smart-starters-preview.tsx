"use client";

import { useState, type FormEvent } from "react";
import {
  createSmartStarter,
  deleteSmartStarter,
  setSmartStarterHidden,
  type PreviewResource,
  type PreviewStarter,
  type SmartStartersPreview,
} from "../../../lib/admin/api/team/smart-starters";
import {
  Badge,
  Button,
  Field,
  Section,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableRowHeader,
  Textarea,
  TextInput,
  eventTrigger,
  useConfirm,
} from "../../ui/console";
import { MutationStatus } from "../error-notice";
import { DateTime } from "../parts";
import { useMutation } from "../use-resource";

/** At most this many starters of the workspace's own (the server refuses more). */
export const OWN_STARTERS_MAX = 4;
const LABEL_MAX = 80;
const PROMPT_MAX = 500;

/**
 * The preview half of Team console › Smart Starters (KOBE-896, SSD5): the suggestions with Hide /
 * Show, the admin's own pinned starters with Delete and the form to add one, and the popular
 * resources with their counts. Members see only what they can open; this list is not filtered.
 */
export function SmartStartersPreviewSections({
  teamId,
  preview,
  onChanged,
}: {
  readonly teamId: string;
  readonly preview: SmartStartersPreview;
  readonly onChanged: () => void;
}) {
  const own = preview.starters.filter((s) => s.origin === "admin");
  const generated = preview.starters.filter((s) => s.origin === "generated");
  return (
    <>
      <OwnStarters teamId={teamId} starters={own} onChanged={onChanged} />
      <Suggestions teamId={teamId} starters={generated} onChanged={onChanged} />
      <Resources resources={preview.resources} />
    </>
  );
}

function OwnStarters({
  teamId,
  starters,
  onChanged,
}: {
  readonly teamId: string;
  readonly starters: readonly PreviewStarter[];
  readonly onChanged: () => void;
}) {
  const mutation = useMutation();
  const [confirm, confirmDialog] = useConfirm();
  const [label, setLabel] = useState("");
  const [prompt, setPrompt] = useState("");
  const full = starters.length >= OWN_STARTERS_MAX;

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const text = prompt.trim()
      ? { label: label.trim(), prompt: prompt.trim() }
      : { label: label.trim() };
    const done = await mutation.run(
      () => createSmartStarter(teamId, text),
      (s) => `"${s.label}" is pinned first in new conversations.`,
    );
    if (done) {
      setLabel("");
      setPrompt("");
      onChanged();
    }
  }

  async function remove(s: PreviewStarter, trigger: HTMLElement | null) {
    const yes = await confirm(
      {
        title: `Delete "${s.label}"?`,
        description: "Members no longer see this starter.",
        confirmLabel: "Delete",
      },
      trigger,
    );
    if (!yes) return;
    const done = await mutation.run(
      () => deleteSmartStarter(teamId, s.id),
      () => `"${s.label}" is deleted.`,
    );
    if (done) onChanged();
  }

  return (
    <Section
      title="Your pinned starters"
      description={`Starters in your own words, shown first, before any suggestion. Up to ${OWN_STARTERS_MAX}; they stay when Smart Starters are turned off.`}
    >
      {starters.length === 0 ? (
        <p className="m-0">No pinned starters yet.</p>
      ) : (
        <ul className="m-0 mb-3 list-none p-0">
          {starters.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center gap-2 py-1">
              <span className="font-medium">{s.label}</span>
              {s.prompt !== s.label && (
                <span className="text-sm text-console-muted">— {s.prompt}</span>
              )}
              <Button
                type="button"
                variant="secondary"
                size="sm"
                aria-label={`Delete ${s.label}`}
                disabled={mutation.pending}
                onClick={(e) => void remove(s, eventTrigger(e))}
              >
                Delete
              </Button>
            </li>
          ))}
        </ul>
      )}
      <form onSubmit={onSubmit} aria-label="Pin a starter">
        <Field
          label="Chip text"
          hint={`What the chip says, up to ${LABEL_MAX} characters.`}
          required
        >
          <TextInput
            maxLength={LABEL_MAX}
            value={label}
            disabled={full}
            onChange={(e) => setLabel(e.target.value)}
          />
        </Field>
        <Field
          label="Message box text (optional)"
          hint={`What the chip puts in the message box, up to ${PROMPT_MAX} characters. Empty: the chip text.`}
        >
          <Textarea
            maxLength={PROMPT_MAX}
            rows={2}
            value={prompt}
            disabled={full}
            onChange={(e) => setPrompt(e.target.value)}
          />
        </Field>
        <div className="my-3">
          <Button
            type="submit"
            variant="primary"
            disabled={mutation.pending || full || label.trim() === ""}
          >
            Pin starter
          </Button>
        </div>
        {full && (
          <p className="m-0 text-sm text-console-muted">
            This workspace has {OWN_STARTERS_MAX} pinned starters: delete one to add another.
          </p>
        )}
      </form>
      <MutationStatus error={mutation.error} notice={mutation.notice} />
      {confirmDialog}
    </Section>
  );
}

function Suggestions({
  teamId,
  starters,
  onChanged,
}: {
  readonly teamId: string;
  readonly starters: readonly PreviewStarter[];
  readonly onChanged: () => void;
}) {
  const mutation = useMutation();

  async function toggle(s: PreviewStarter) {
    const done = await mutation.run(
      () => setSmartStarterHidden(teamId, s.id, !s.hidden),
      (saved) =>
        saved.hidden
          ? `"${s.label}" is hidden. It stays hidden while members keep asking about it.`
          : `"${s.label}" is shown again.`,
    );
    if (done) onChanged();
  }

  return (
    <Section
      title="Suggestions"
      description="Requests at least three members made in the last 30 days, reworded by the workspace's default model. Hide one to keep it out of everyone's chips."
    >
      {starters.length === 0 ? (
        <p className="m-0">
          No suggestions yet. They appear after a refresh once at least three members asked about
          the same kind of thing.
        </p>
      ) : (
        <Table caption="Suggestions" hideCaption>
          <TableHead>
            <TableRow>
              <TableHeader>Suggestion</TableHeader>
              <TableHeader>Members</TableHeader>
              <TableHeader>Status</TableHeader>
              <TableHeader>
                <span className="sr-only">Actions</span>
              </TableHeader>
            </TableRow>
          </TableHead>
          <TableBody>
            {starters.map((s) => (
              <TableRow key={s.id}>
                <TableRowHeader>
                  <span className="block">{s.label}</span>
                  {s.prompt !== s.label && (
                    <span className="block text-sm text-console-muted">{s.prompt}</span>
                  )}
                </TableRowHeader>
                <TableCell>{s.memberCount ?? "—"}</TableCell>
                <TableCell>
                  {s.hidden ? (
                    <Badge tone="neutral">Hidden</Badge>
                  ) : s.pinned ? (
                    <Badge tone="accent">Pinned</Badge>
                  ) : (
                    <Badge tone="done">Shown</Badge>
                  )}
                </TableCell>
                <TableCell>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    aria-label={`${s.hidden ? "Show" : "Hide"} ${s.label}`}
                    disabled={mutation.pending}
                    onClick={() => void toggle(s)}
                  >
                    {s.hidden ? "Show" : "Hide"}
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      <MutationStatus error={mutation.error} notice={mutation.notice} />
    </Section>
  );
}

const KIND_LABELS: Readonly<Record<PreviewResource["kind"], string>> = {
  project: "Project",
  project_file: "Project file",
  connector: "Connector",
};

function Resources({ resources }: { readonly resources: readonly PreviewResource[] }) {
  return (
    <Section
      title="Popular resources"
      description="Projects, project files and connectors at least three members used in the last 30 days. Each member sees a chip only for what they can open."
    >
      {resources.length === 0 ? (
        <p className="m-0">No popular resources yet.</p>
      ) : (
        <Table caption="Popular resources" hideCaption>
          <TableHead>
            <TableRow>
              <TableHeader>Resource</TableHeader>
              <TableHeader>Kind</TableHeader>
              <TableHeader>Members</TableHeader>
              <TableHeader>Conversations</TableHeader>
              <TableHeader>Last used</TableHeader>
            </TableRow>
          </TableHead>
          <TableBody>
            {resources.map((r) => (
              <TableRow key={r.id}>
                <TableRowHeader>
                  {r.name ?? "(removed)"}
                  {r.detail && <span className="block text-sm text-console-muted">{r.detail}</span>}
                </TableRowHeader>
                <TableCell>{KIND_LABELS[r.kind]}</TableCell>
                <TableCell>{r.memberCount}</TableCell>
                <TableCell>{r.useCount}</TableCell>
                <TableCell>
                  <DateTime value={r.lastUsedAt} compact />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </Section>
  );
}
