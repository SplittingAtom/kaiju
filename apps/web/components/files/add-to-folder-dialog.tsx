"use client";

/**
 * Files of My files into a shared folder, or a project that saves directly (KOBE-1206; Shared Folders
 * UI7): after every drop, and from "Add to shared folder…". It says who will be able to read the
 * files, asks for each taken name what to do, and offers Copy or Move. Cancel changes nothing.
 * Loaded when it opens (`file-browser-dialogs.tsx`).
 */
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { workspacePathIssue, type AddChoice } from "@kaiju/protocol";
import type { FileEntry } from "../../lib/files/api";
import type { DirectFiles } from "../../lib/projects/direct-files";
import type { DirectTarget } from "../../lib/projects/direct-files-api";
import {
  takenOf,
  type AddAnswer,
  type AddPreview,
  type TakenFile,
} from "../../lib/projects/direct-save";
import { toast } from "../../lib/ui/toast";
import { cn } from "../../lib/utils";
import { usePreview, WhatMoves } from "./folder-preview";
import { outOfSight } from "./name-dialog";

const BUTTON = "rounded-md border px-2 py-0.5 text-xs disabled:opacity-50";
const FIELD = "border-input bg-background rounded-md border px-1.5 py-0.5 text-sm";

export type AddMode = "copy" | "move";
export type AddedFiles = AddAnswer & { readonly target: DirectTarget; readonly mode: AddMode };
type Entry = Pick<FileEntry, "name" | "path" | "type">;
type How = "name" | "overwrite";

const countOf = (n: number) => (n === 1 ? "1 file" : `${n.toLocaleString("en-US")} files`);
const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
/** "Brand", "Brand / drafts". */
const placeOf = (t: DirectTarget) => (t.path === "" ? t.name : `${t.name} / ${t.path}`);

export const addedText = ({ added, mode, target }: AddedFiles): string =>
  `${mode === "move" ? "Moved" : "Copied"} ${countOf(added.length)} to ${placeOf(target)}`;

const nameIssue = (name: string): string | undefined =>
  name.trim() === ""
    ? "Give it a name."
    : name.includes("/") || workspacePathIssue(name) !== undefined
      ? `${name} can't be used as a file name.`
      : undefined;

export default function AddToFolderDialog({
  entry,
  into,
  targets,
  files,
  onDone,
  onAway,
  onCancel,
}: {
  /** The file or folder of My files. */
  readonly entry: Entry;
  /** Where it was dropped; absent: the member picks one of `targets`. */
  readonly into?: DirectTarget | undefined;
  readonly targets: readonly DirectTarget[];
  readonly files: Pick<DirectFiles, "previewAdd" | "addFromMyFiles">;
  onDone(result: AddedFiles): void;
  /** Done after the member left the dialog. */
  onAway(result: AddedFiles): void;
  onCancel(): void;
}) {
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const [picked, setPicked] = useState(0);
  const target = into ?? targets[picked] ?? targets[0];
  const targetId = target?.id;
  const folder = target?.path ?? "";

  const ask = useCallback(
    () => ({ paths: [entry.path], ...(folder === "" ? {} : { folder }) }),
    [entry.path, folder],
  );
  const read = useCallback(() => files.previewAdd(targetId ?? "", ask()), [files, targetId, ask]);
  const preview = usePreview<AddPreview>(
    targetId === undefined ? undefined : read,
    `${targetId ?? ""}:${folder}`,
  );

  /** The names a save found taken after the preview; they replace the preview's. */
  const [late, setLate] = useState<readonly TakenFile[] | null>(null);
  /** What the member chose for the others before that. */
  const [settled, setSettled] = useState<readonly AddChoice[]>([]);
  const [all, setAll] = useState<How>("name");
  const [hows, setHows] = useState<ReadonlyMap<string, How>>(new Map());
  const [names, setNames] = useState<ReadonlyMap<string, string>>(new Map());
  const [held, setHeld] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState<AddMode | null>(null);
  const forget = () => {
    setLate(null);
    setSettled([]);
    setHows(new Map());
    setNames(new Map());
    setProblem(null);
  };

  const ready = preview.status === "ready";
  const taken = late ?? (ready ? preview.preview.taken : []);
  const mayMove = ready && preview.preview.mayMove && !held;
  const howOf = (t: TakenFile): How =>
    t.currentSha256 === undefined ? "name" : (hows.get(t.source) ?? all);
  const newName = (t: TakenFile) => names.get(t.source) ?? t.suggestion;
  const choiceFor = (t: TakenFile): AddChoice =>
    howOf(t) === "overwrite" && t.currentSha256 !== undefined
      ? { source: t.source, overwrite_sha256: t.currentSha256 }
      : { source: t.source, name: newName(t) };

  useEffect(() => root.current?.focus(), []);

  const send = async (mode: AddMode) => {
    if (busy !== null || target === undefined || !ready) return;
    const issue = taken
      .filter((t) => howOf(t) === "name")
      .map((t) => nameIssue(newName(t)))
      .find((i) => i !== undefined);
    setProblem(issue ?? null);
    if (issue !== undefined) return;
    const choices = [...settled, ...taken.map(choiceFor)];
    // The focus stays in the dialog, whose buttons are off meanwhile.
    root.current?.focus();
    setBusy(mode);
    const res = await files.addFromMyFiles(target.id, {
      ...ask(),
      mode,
      files_sha256: preview.preview.filesSha256,
      choices,
    });
    setBusy(null);
    const here = root.current;
    if (here === null || outOfSight(here)) {
      if (res.ok) toast.success(addedText({ ...res.data, target, mode }), { duration: 8_000 });
      else {
        toast.error(`${entry.name} was not added to ${target.name}`, {
          description: res.error.message,
        });
      }
    }
    if (res.ok) return (here === null ? onAway : onDone)({ ...res.data, target, mode });
    if (here === null) return;
    const again = takenOf(res.error);
    if (again !== undefined) {
      const open = new Set(again.map((t) => t.source));
      setSettled(choices.filter((c) => !open.has(c.source)));
      setLate(again);
      setAll("name");
      setHows(new Map());
      setNames(new Map());
    } else {
      if (res.error.code === "files_changed") {
        // Other files than were listed here: the list is read again, with its questions.
        forget();
        setAll("name");
        preview.reload();
      }
      if (res.error.code === "legal_hold") setHeld(true);
      setProblem(res.error.message);
    }
    here.focus();
  };

  const off = busy !== null || !ready;
  return (
    <div
      ref={root}
      role="dialog"
      // A click on a switched-off button leaves the focus in here, where Escape is heard.
      tabIndex={-1}
      aria-labelledby={`${id}-t`}
      aria-describedby={`${id}-h`}
      className="border-border mt-1 flex flex-col gap-1.5 rounded-md border p-2 text-xs outline-none"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          if (busy === null) onCancel();
        }
      }}
    >
      <p id={`${id}-t`} className="m-0 font-medium">
        {into === undefined
          ? `Add ${entry.name} to a shared folder`
          : `Add ${entry.name} to ${placeOf(into)}`}
      </p>
      <fieldset disabled={busy !== null} className="m-0 flex min-w-0 flex-col gap-1.5 border-0 p-0">
        {into === undefined && (
          <>
            <label htmlFor={`${id}-f`}>Shared folder</label>
            <select
              id={`${id}-f`}
              value={picked}
              className={FIELD}
              onChange={(e) => {
                setPicked(Number(e.currentTarget.value));
                forget();
              }}
            >
              {targets.map((t, i) => (
                <option key={`${t.id}:${t.path}`} value={i}>
                  {placeOf(t)}
                </option>
              ))}
            </select>
            <p className="text-muted-foreground m-0">
              Open a shared folder in the rail to list the folders inside it here.
            </p>
          </>
        )}
        <div id={`${id}-h`} className="text-muted-foreground flex flex-col gap-1">
          <p className="text-foreground m-0">
            Everyone in this workspace will be able to read{" "}
            {entry.type === "dir" ? "these files" : "this file"}.
          </p>
          <WhatMoves state={preview} count={(n) => `${countOf(n)}.`} />
        </div>
        {ready && taken.length > 0 && (
          <TakenNames
            id={id}
            taken={taken}
            again={late !== null}
            all={all}
            howOf={howOf}
            newName={newName}
            onAll={(how) => {
              setAll(how);
              setHows(new Map());
            }}
            onHow={(source, how) => setHows((m) => new Map(m).set(source, how))}
            onName={(source, name) => setNames((m) => new Map(m).set(source, name))}
          />
        )}
        {ready && (
          <p className="text-muted-foreground m-0">
            {mayMove
              ? "Copy leaves the originals in My files. Move takes them out of My files once the shared version is saved."
              : "Copy leaves the originals in My files. They can't be moved: a legal hold keeps them there."}
          </p>
        )}
      </fieldset>
      {problem !== null && (
        <p role="alert" className="text-destructive m-0">
          {problem}
        </p>
      )}
      {busy !== null && (
        <p role="status" className="text-muted-foreground m-0">
          {busy === "move" ? "Moving" : "Copying"} the files… This can take a moment and can&apos;t
          be stopped.
        </p>
      )}
      <div className="flex justify-end gap-2">
        <button type="button" className={BUTTON} disabled={busy !== null} onClick={onCancel}>
          Cancel
        </button>
        {(!ready || mayMove) && (
          <button type="button" className={BUTTON} disabled={off} onClick={() => void send("move")}>
            Move
          </button>
        )}
        <button type="button" className={BUTTON} disabled={off} onClick={() => void send("copy")}>
          Copy
        </button>
      </div>
    </div>
  );
}

function HowRadios({
  name,
  legend,
  how,
  labels,
  overwrite,
  onHow,
}: {
  readonly name: string;
  readonly legend: string;
  readonly how: How | null;
  readonly labels: Readonly<Record<How, string>>;
  /** False where there is no file to overwrite. */
  readonly overwrite: boolean;
  onHow(how: How): void;
}) {
  return (
    <div role="radiogroup" aria-label={legend} className="flex flex-wrap gap-x-3 gap-y-0.5">
      {(["name", "overwrite"] as const).map((value) => (
        <label
          key={value}
          className={cn(
            "flex items-center gap-1.5",
            value === "overwrite" && !overwrite && "opacity-50",
          )}
        >
          <input
            type="radio"
            name={name}
            checked={how === value}
            disabled={value === "overwrite" && !overwrite}
            onChange={() => onHow(value)}
          />
          {labels[value]}
        </label>
      ))}
    </div>
  );
}

/** The taken names: one answer for all of them, or one for each. */
function TakenNames({
  id,
  taken,
  again,
  all,
  howOf,
  newName,
  onAll,
  onHow,
  onName,
}: {
  readonly id: string;
  readonly taken: readonly TakenFile[];
  /** A save was refused over them: they changed while the member decided. */
  readonly again: boolean;
  readonly all: How;
  howOf(t: TakenFile): How;
  newName(t: TakenFile): string;
  onAll(how: How): void;
  onHow(source: string, how: How): void;
  onName(source: string, name: string): void;
}) {
  const mixed = taken.some((t) => t.currentSha256 !== undefined && howOf(t) !== all);
  const names =
    taken.length === 1 ? "1 name is" : `${taken.length.toLocaleString("en-US")} names are`;
  return (
    <div className="flex flex-col gap-1.5">
      <p role="status" className="m-0">
        {again
          ? `Nothing was saved yet: meanwhile ${names} taken, or the file there changed. `
          : `${names} taken already. `}
        {taken.some((t) => t.currentSha256 !== undefined) &&
          "An overwritten version stays in History."}
      </p>
      {taken.length > 1 && (
        <HowRadios
          name={`${id}-all`}
          legend="All taken names"
          how={mixed ? null : all}
          labels={{ name: "New names for all", overwrite: "Overwrite all" }}
          overwrite={taken.some((t) => t.currentSha256 !== undefined)}
          onHow={onAll}
        />
      )}
      <ul className="m-0 flex max-h-60 list-none flex-col gap-2 overflow-auto p-0.5">
        {taken.map((t, i) => (
          <li key={t.source} className="flex flex-col gap-1">
            <span className="truncate font-medium" title={t.path}>
              {t.path}
            </span>
            <HowRadios
              name={`${id}-${i}`}
              legend={`What to do with ${t.path}`}
              how={howOf(t)}
              labels={{ name: "Save under a new name", overwrite: "Overwrite" }}
              overwrite={t.currentSha256 !== undefined}
              onHow={(how) => onHow(t.source, how)}
            />
            {howOf(t) === "name" && (
              <input
                aria-label={`New name for ${nameOf(t.path)}`}
                value={newName(t)}
                maxLength={255}
                className={FIELD}
                onChange={(e) => onName(t.source, e.currentTarget.value)}
              />
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
