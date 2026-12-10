"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { ApiError } from "../../../lib/api/client";
import { createMemoryItemsApi, type MemoryItem } from "../../../lib/memory/items-api";
import {
  describePreviewError,
  previewMemory,
  type PreviewLayer,
  type PreviewResult,
  type WorkbenchLevel,
} from "../../../lib/memory/workbench-api";
import { ErrorNotice } from "../../admin/error-notice";
import { type Done } from "../item-row";
import { UndoBar } from "../my-memories";
import { type RowEditing } from "./candidate-row";
import { Composer, SITE_LAYERS, emptyComposer, requestOf, type ComposerState } from "./composer";
import { PICKED_HEADING, RECALL_HEADING, rowSelector } from "./ids";
import { WorkbenchResults } from "./results";

type RunState =
  | { readonly status: "idle" }
  | { readonly status: "error"; readonly error: ApiError }
  | { readonly status: "ready"; readonly result: PreviewResult };

/** The layers a viewer may change from the Workbench (MW-11), by what they curate. */
export interface WorkbenchRights {
  /** Their own personal and portable memories (My memory only). */
  readonly own: boolean;
  /** Workspace memories (Team admins and Workspace memory stewards). */
  readonly team: boolean;
  /** Site memories (Site admins and Site memory stewards, from the Site console). */
  readonly site: boolean;
  /** Site Policy (Site admins). */
  readonly policy: boolean;
}

/**
 * The Memory Workbench (KOBE-958; spec docs/specs/memory-workbench.md): one component in three
 * places (§5.2). My memory previews the viewer's own full view in the active Workspace; the
 * Workspace console all members or one member, shared layers only (MW-7); the Site console a
 * Workspace the viewer is a member of, or Site layers only (MW-15, MW-16). A change made from a
 * row (MW-11) goes through the Memories tab's own checks, then the preview runs again.
 */
export function Workbench({
  level,
  teamId,
  rights,
  workspaces,
  initial,
}: {
  readonly level: WorkbenchLevel;
  /** The active Workspace (sent as `X-Kaiju-Team`); undefined in the Site console without one. */
  readonly teamId: string | undefined;
  readonly rights: WorkbenchRights;
  /** Site console: Workspaces the viewer is a member of. */
  readonly workspaces?: readonly { readonly id: string; readonly name: string }[];
  /** "Why these memories?" from an answer (MW-9): its prompt and run. */
  readonly initial?: { readonly prompt: string | null; readonly sourceRunId: string };
}) {
  const [form, setForm] = useState<ComposerState>(() => ({
    ...emptyComposer(level === "site" ? (teamId ?? workspaces?.[0]?.id ?? SITE_LAYERS) : ""),
    ...(initial
      ? {
          prompt: initial.prompt ?? "",
          sourceRunId: initial.sourceRunId,
          sourceLost: initial.prompt === null,
        }
      : {}),
  }));
  const [run, setRun] = useState<RunState>({ status: "idle" });
  const [pending, setPending] = useState(false);
  const [done, setDone] = useState<{
    readonly n: number;
    readonly done: Done;
    readonly itemId: string;
  } | null>(null);
  /** After a preview: a heading id, or the row of an item (`{ item }`) when it is still shown. */
  const [focus, setFocus] = useState<string | { readonly item: string } | null>(null);
  const generation = useRef(0);
  const lastForm = useRef<ComposerState | null>(null);

  // Writes go to the active Workspace (Site memories too, as on the Site console's Memories tab).
  const api = useMemo(() => createMemoryItemsApi(teamId), [teamId]);
  const siteLayers = level === "site" && form.workspace === SITE_LAYERS;
  const pickerTeamId = level !== "site" ? teamId : form.workspace === teamId ? teamId : undefined;

  const preview = async (
    state: ComposerState,
    after: string | { readonly item: string } | null,
  ) => {
    const mine = ++generation.current;
    lastForm.current = state;
    setPending(true);
    const res = await previewMemory(level, teamId, requestOf(level, state));
    if (mine !== generation.current) return;
    setPending(false);
    setRun(
      res.ok
        ? { status: "ready", result: res.data }
        : { status: "error", error: { ...res.error, message: describePreviewError(res.error) } },
    );
    if (res.ok && after !== null) setFocus(after);
  };

  // "Why these memories?" opens with its message ready: preview it at once.
  const started = useRef(false);
  useEffect(() => {
    if (started.current || !initial?.prompt || initial.prompt.trim() === "") return;
    started.current = true;
    void preview(form, null);
    // Once, on mount, with the prefilled form.
  }, []);

  // A changed memory may move between groups or leave them: its row if still shown, else Picked.
  useEffect(() => {
    if (focus === null) return;
    const row =
      typeof focus === "string"
        ? null
        : document.querySelector<HTMLElement>(rowSelector(focus.item));
    (row ?? document.getElementById(typeof focus === "string" ? focus : PICKED_HEADING))?.focus();
    setFocus(null);
  }, [focus]);

  const rerun = (itemId: string | null) => {
    if (lastForm.current !== null)
      void preview(lastForm.current, itemId === null ? PICKED_HEADING : { item: itemId });
  };

  const editing: RowEditing = {
    api,
    canChange: (layer: PreviewLayer) =>
      layer === "user" || layer === "portable"
        ? rights.own
        : layer === "team"
          ? rights.team && !siteLayers
          : layer === "site"
            ? rights.site
            : rights.policy,
    canSetPolicy: rights.policy,
    busy: pending,
    onChanged: (item: MemoryItem, d: Done) => {
      setDone((prev) => ({ n: (prev?.n ?? 0) + 1, done: d, itemId: item.id }));
      rerun(item.id);
    },
  };

  return (
    <div>
      <p className="m-0 mb-4 text-console-muted">
        {level === "me"
          ? "See which memories and notes an agent would get for a prompt, and why each memory is or isn't picked. A preview records nothing and changes nothing."
          : "See which shared memories and notes an agent would get for a prompt in this workspace, for all members or one member, and why each memory is or isn't picked. A preview records nothing and changes nothing."}
      </p>
      <Composer
        level={level}
        value={form}
        onChange={setForm}
        busy={pending}
        pickerTeamId={pickerTeamId}
        {...(workspaces ? { workspaces } : {})}
        onRun={(mode) => void preview(form, mode === "recall" ? RECALL_HEADING : PICKED_HEADING)}
      />
      <div role="status" className="mt-4">
        {pending && <p className="m-0">Previewing…</p>}
        {done && (
          // Off while the preview runs again, like the rows (a click would act on old results).
          <fieldset disabled={pending} className="m-0 min-w-0 border-0 p-0">
            <UndoBar
              key={done.n}
              done={done.done}
              known={new Map()}
              onUndone={() => rerun(done.itemId)}
            />
          </fieldset>
        )}
      </div>
      {run.status === "error" && <ErrorNotice error={run.error} />}
      {run.status === "ready" && (
        <WorkbenchResults result={run.result} editing={editing} busy={pending} />
      )}
    </div>
  );
}
