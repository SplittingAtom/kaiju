"use client";

/**
 * Attach to new conversations (KOBE-1209, AT9): the folder's owners and Workspace admins set it, in
 * a dialog that says it reaches everyone. Loaded with the folder's Settings tab.
 */
import { useMemo, useRef, useState } from "react";
import { MARKED_FOLDERS_MAX } from "@kaiju/protocol";
import { formatBytes } from "../../lib/files/format";
import {
  createAttachedApi,
  markedFoldersOf,
  type MarkedFolder,
  type MarkedRoom,
} from "../../lib/folders/attached-api";
import type { Project } from "../../lib/projects/api";
import { visible } from "../../lib/security/visible";
import { useTeamAccess } from "../admin/console-context";
import { ErrorNotice, PageMutationStatus } from "../admin/error-notice";
import { useResource } from "../admin/use-resource";
import { useProjectMutation } from "../projects/use-project-mutation";
import { Button, ChoiceGroup, Dialog, DialogClose, Radio, Section } from "../ui/console";

export function AttachToNew({
  folder,
  canManage,
  onChanged,
}: {
  readonly folder: Project;
  readonly canManage: boolean;
  readonly onChanged: () => void;
}) {
  const teamId = useTeamAccess().team.id;
  const api = useMemo(() => createAttachedApi(teamId), [teamId]);
  const mutation = useProjectMutation();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const marked = folder.attachToNew === true;
  const room = useResource(() => api.room(folder.id));

  async function unmark() {
    const done = await mutation.run(
      () => api.unmark(folder.id),
      () => "New conversations no longer get this folder. Those that have it keep it.",
    );
    if (done) changed();
  }

  function changed() {
    room.reload();
    onChanged();
  }

  return (
    <Section
      title="New conversations"
      description={
        marked
          ? "Every new conversation in this workspace gets this folder. Members can take it off theirs."
          : "New conversations don't get this folder by themselves. Members attach it when they need it."
      }
    >
      <PageMutationStatus error={mutation.error} notice={mutation.notice} panelOpen={open} />
      {room.state.status === "ready" && (
        <p className="m-0 mb-2 text-sm text-console-muted">{roomText(room.state.data)}</p>
      )}
      {canManage && (
        <Button
          ref={button}
          loading={mutation.pending}
          onClick={() => {
            if (marked) return void unmark();
            mutation.clear();
            setOpen(true);
          }}
        >
          {marked ? "Stop attaching to new conversations" : "Attach to new conversations…"}
        </Button>
      )}
      {open && (
        <MarkDialog
          folder={folder}
          mutation={mutation}
          mark={(replace) => api.mark(folder.id, replace)}
          returnFocus={() => button.current}
          onClose={() => setOpen(false)}
          onMarked={() => {
            setOpen(false);
            changed();
          }}
        />
      )}
    </Section>
  );
}

/** AT9: what the folders that attach to new conversations hold, beside the limit. */
function roomText({ marked, sizeBytes, markedBytes, limitBytes }: MarkedRoom): string {
  const together = `The folders new conversations get hold ${formatBytes(markedBytes)} together; the limit is ${formatBytes(limitBytes)}.`;
  return marked
    ? `${together} This one holds ${formatBytes(sizeBytes)}.`
    : `${together} This one would add ${formatBytes(sizeBytes)}.`;
}

function MarkDialog({
  folder,
  mutation,
  mark,
  returnFocus,
  onClose,
  onMarked,
}: {
  readonly folder: Project;
  readonly mutation: ReturnType<typeof useProjectMutation>;
  readonly mark: (replace?: string) => ReturnType<ReturnType<typeof createAttachedApi>["mark"]>;
  readonly returnFocus: () => HTMLElement | null;
  readonly onClose: () => void;
  readonly onMarked: () => void;
}) {
  const { pending, error } = mutation;
  /** The folders marked now, once the server said there is no room. */
  const [taken, setTaken] = useState<readonly MarkedFolder[] | null>(null);
  const [replace, setReplace] = useState<string | null>(null);
  const first = useRef<HTMLInputElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const offered = taken?.filter((f) => f.canReplace) ?? [];
  const stuck = taken !== null && offered.length === 0;
  const replaced = offered.find((f) => f.id === replace);

  async function submit() {
    let folders: readonly MarkedFolder[] | undefined;
    const done = await mutation.run(
      async () => {
        const res = await mark(replaced?.id);
        folders = res.ok ? undefined : markedFoldersOf(res.error);
        return res;
      },
      () =>
        replaced
          ? `Every new conversation now gets this folder, in place of ${visible(replaced.name)}.`
          : "Every new conversation now gets this folder.",
    );
    if (done) return onMarked();
    if (folders === undefined) return;
    mutation.clear();
    setTaken(folders);
    setReplace(null);
    // The form changed under the button: the choice takes the focus (or Close, without one).
    setTimeout(() => (first.current ?? cancel.current)?.focus(), 0);
  }

  return (
    <Dialog
      open
      onOpenChange={(next) => !next && onClose()}
      returnFocus={returnFocus}
      title={`Attach ${visible(folder.name)} to new conversations?`}
      description="This reaches everyone: each new conversation of every member in this workspace gets the folder, and its agent can read it. Members can take it off theirs. Conversations that exist already and schedules don't change. Everyone's agents read its text, which can carry instructions, so only attach a folder whose editors you trust."
    >
      <form
        aria-label="Attach to new conversations"
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (!stuck && (taken === null || replaced)) void submit();
        }}
      >
        {offered.length > 0 && (
          <ChoiceGroup
            legend={`Which folder should ${visible(folder.name)} replace?`}
            hint={
              offered.length === taken?.length
                ? `At most ${MARKED_FOLDERS_MAX} folders can attach to new conversations.`
                : `At most ${MARKED_FOLDERS_MAX} folders can attach to new conversations. You can replace the ones you own; a workspace admin can replace any.`
            }
            stacked
            required
          >
            {offered.map((f, i) => (
              <Radio
                key={f.id}
                {...(i === 0 ? { ref: first } : {})}
                name="replace"
                label={`${visible(f.name)} (${formatBytes(f.sizeBytes)})`}
                checked={f.id === replace}
                disabled={pending}
                onChange={() => setReplace(f.id)}
              />
            ))}
          </ChoiceGroup>
        )}
        {stuck && (
          <div role="alert">
            <p className="m-0">
              At most {MARKED_FOLDERS_MAX} folders can attach to new conversations, and none of
              these is yours to replace: {taken.map((f) => visible(f.name)).join(", ")}. Ask a
              workspace admin to replace one.
            </p>
          </div>
        )}
        {error && <ErrorNotice error={error} />}
        <div className="flex flex-wrap justify-end gap-2">
          <DialogClose asChild>
            <Button ref={cancel}>{stuck ? "Close" : "Cancel"}</Button>
          </DialogClose>
          {!stuck && (
            <Button
              type="submit"
              variant="primary"
              loading={pending}
              disabled={taken !== null && !replaced}
            >
              {taken === null ? "Attach to new conversations" : "Replace"}
            </Button>
          )}
        </div>
      </form>
    </Dialog>
  );
}
