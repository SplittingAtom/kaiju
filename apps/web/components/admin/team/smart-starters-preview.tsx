"use client";

import { EyeIcon, EyeOffIcon, Trash2Icon } from "lucide-react";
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
  EntityPanel,
  Field,
  IconButton,
  ListEmpty,
  ListSection,
  RowActions,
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
  useEntityPanel,
} from "../../ui/console";
import { ErrorNotice, MutationStatus, PageMutationStatus } from "../error-notice";
import { DateTime } from "../parts";
import { useMutation } from "../use-resource";

/** At most this many starters of the workspace's own (the server refuses more). */
export const OWN_STARTERS_MAX = 4;
const LABEL_MAX = 80;
const PROMPT_MAX = 500;
/** The + and empty-state label, and the panel's title (KOBE-998). */
const PIN_A_STARTER = "Pin a starter";

/**
 * The preview half of Team console › Smart Starters (KOBE-896, SSD5): the suggestions with Hide /
 * Show, the admin's own pinned starters with Delete and "Pin a starter" in a side panel (KOBE-998,
 * LP-B), and the popular resources with their counts. Members see only what they can open; this list is not filtered.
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
  const panel = useEntityPanel<never>();
  const full = starters.length >= OWN_STARTERS_MAX;

  function open(trigger: HTMLElement | null) {
    mutation.clear();
    panel.create(trigger);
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
    <ListSection
      id="pinned-starters"
      title="Your pinned starters"
      count={starters.length}
      description={`Starters in your own words, shown first, before any suggestion. Up to ${OWN_STARTERS_MAX}; they stay when Smart Starters are turned off.`}
      addLabel={PIN_A_STARTER}
      onAdd={open}
      addRef={panel.addRef}
      addDisabled={full}
      addDescription={
        full ? `${OWN_STARTERS_MAX} pinned already: delete one to add another` : undefined
      }
    >
      <PageMutationStatus error={mutation.error} notice={mutation.notice} panelOpen={panel.open} />
      {starters.length === 0 ? (
        <ListEmpty title="No pinned starters yet." addLabel={PIN_A_STARTER} onAdd={open} />
      ) : (
        <Table caption="Your pinned starters" hideCaption>
          <TableHead>
            <TableRow>
              <TableHeader>Chip text</TableHeader>
              <TableHeader>Message box text</TableHeader>
              <TableHeader>
                <span className="sr-only">Actions</span>
              </TableHeader>
            </TableRow>
          </TableHead>
          <TableBody>
            {starters.map((s) => (
              <TableRow key={s.id}>
                <TableRowHeader>{s.label}</TableRowHeader>
                <TableCell>
                  {s.prompt === s.label ? (
                    <span className="text-console-muted">The chip text</span>
                  ) : (
                    s.prompt
                  )}
                </TableCell>
                <TableCell>
                  <RowActions>
                    <IconButton
                      icon={Trash2Icon}
                      variant="danger"
                      label={`Delete ${s.label}`}
                      disabled={mutation.pending}
                      onClick={(e) => void remove(s, eventTrigger(e))}
                    />
                  </RowActions>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {full && (
        <p className="m-0 mt-2 text-sm text-console-muted">
          This workspace has {OWN_STARTERS_MAX} pinned starters: delete one to add another.
        </p>
      )}
      <EntityPanel
        open={panel.open}
        onOpenChange={panel.onOpenChange}
        returnFocus={panel.returnFocus}
        title={PIN_A_STARTER}
        description="Shown first in every member's new conversations, before any suggestion."
      >
        <PinStarterForm
          teamId={teamId}
          mutation={mutation}
          onPinned={() => {
            panel.close();
            onChanged();
          }}
        />
      </EntityPanel>
      {confirmDialog}
    </ListSection>
  );
}

function PinStarterForm({
  teamId,
  mutation,
  onPinned,
}: {
  readonly teamId: string;
  readonly mutation: ReturnType<typeof useMutation>;
  readonly onPinned: () => void;
}) {
  const [label, setLabel] = useState("");
  const [prompt, setPrompt] = useState("");

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const text = prompt.trim()
      ? { label: label.trim(), prompt: prompt.trim() }
      : { label: label.trim() };
    const done = await mutation.run(
      () => createSmartStarter(teamId, text),
      (s) => `"${s.label}" is pinned first in new conversations.`,
    );
    if (done) onPinned();
  }

  return (
    <form onSubmit={onSubmit} aria-label={PIN_A_STARTER} className="flex flex-col gap-3">
      <Field label="Chip text" hint={`What the chip says, up to ${LABEL_MAX} characters.`} required>
        <TextInput maxLength={LABEL_MAX} value={label} onChange={(e) => setLabel(e.target.value)} />
      </Field>
      <Field
        label="Message box text (optional)"
        hint={`What the chip puts in the message box, up to ${PROMPT_MAX} characters. Empty: the chip text.`}
      >
        <Textarea
          maxLength={PROMPT_MAX}
          rows={3}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
        />
      </Field>
      {mutation.error && <ErrorNotice error={mutation.error} />}
      <div>
        <Button
          type="submit"
          variant="primary"
          loading={mutation.pending}
          disabled={label.trim() === ""}
        >
          Pin starter
        </Button>
      </div>
    </form>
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
    <ListSection
      id="starter-suggestions"
      title="Suggestions"
      count={starters.length}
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
                  {/* A generated suggestion is shown or hidden, never Pinned: only the admin's
                      own starters are (KOBE-1149). */}
                  {s.hidden ? (
                    <Badge tone="neutral">Hidden</Badge>
                  ) : (
                    <Badge tone="done">Shown</Badge>
                  )}
                </TableCell>
                <TableCell>
                  <RowActions>
                    <IconButton
                      icon={s.hidden ? EyeIcon : EyeOffIcon}
                      label={`${s.hidden ? "Show" : "Hide"} ${s.label}`}
                      disabled={mutation.pending}
                      onClick={() => void toggle(s)}
                    />
                  </RowActions>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      <MutationStatus error={mutation.error} notice={mutation.notice} />
    </ListSection>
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
