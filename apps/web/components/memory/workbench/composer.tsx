"use client";

import { useState, type FormEvent } from "react";
import { listTeamMembers } from "../../../lib/admin/api/team/members";
import {
  BUDGET_KIB_MAX,
  BUDGET_KIB_MIN,
  PROMPT_MAX_CHARS,
  listPreviewAgents,
  type PreviewRequest,
  type WorkbenchLevel,
} from "../../../lib/memory/workbench-api";
import { createProjectsApi } from "../../../lib/projects/api";
import { useResource } from "../../admin/use-resource";
import { Button, Checkbox, ChoiceGroup, Field, Radio, Select, Textarea } from "../../ui/console";

const PROMPT_ID = "workbench-prompt";

/** "Site layers only" in the Site console's Workspace picker (MW-15). */
export const SITE_LAYERS = "site-layers";

export interface ComposerState {
  readonly prompt: string;
  /** `team:<id>` or `site:<id>`; "" = no agent (notes and memories). */
  readonly agent: string;
  readonly projectId: string;
  readonly viewpoint: "all_members" | "member";
  readonly memberId: string;
  /** "" = the Site's budget. */
  readonly budgetKib: string;
  readonly waitForVectors: boolean;
  /** Site console: a Workspace id or {@link SITE_LAYERS}. */
  readonly workspace: string;
  /** Started from one of the viewer's messages (MW-9). */
  readonly sourceRunId: string | null;
  /** Its text didn't reach the Workbench (a reload, storage off): the prompt is the viewer's. */
  readonly sourceLost?: boolean;
}

export const emptyComposer = (workspace = ""): ComposerState => ({
  prompt: "",
  agent: "",
  projectId: "",
  viewpoint: "all_members",
  memberId: "",
  budgetKib: "",
  waitForVectors: false,
  workspace,
  sourceRunId: null,
});

/** The request a composer state makes at a level. */
export function requestOf(level: WorkbenchLevel, s: ComposerState): PreviewRequest {
  const budget = s.budgetKib === "" ? {} : { budgetKib: Number(s.budgetKib) };
  if (level === "site" && s.workspace === SITE_LAYERS)
    return { prompt: s.prompt, siteLayersOnly: true, ...budget };
  const [scope, id] = s.agent.split(":");
  return {
    prompt: s.prompt,
    ...(level === "me"
      ? {}
      : {
          viewpoint:
            s.viewpoint === "member" && s.memberId !== ""
              ? { kind: "member" as const, userId: s.memberId }
              : { kind: "all_members" as const },
        }),
    ...((scope === "team" || scope === "site") && id ? { agent: { scope, id } } : {}),
    ...(s.projectId !== "" ? { projectId: s.projectId } : {}),
    ...(s.sourceRunId !== null ? { sourceRunId: s.sourceRunId } : {}),
    ...(s.waitForVectors ? { waitForVectors: true } : {}),
    ...(level === "site" && s.workspace !== "" ? { workspaceId: s.workspace } : {}),
    ...budget,
  };
}

const BUDGETS = Array.from(
  { length: BUDGET_KIB_MAX - BUDGET_KIB_MIN + 1 },
  (_, i) => BUDGET_KIB_MIN + i,
);

/**
 * The Workbench composer (§5.3; MW-4, MW-9, MW-12, MW-15): prompt, agent, project, viewpoint
 * (consoles), budget override, Workspace (Site console), Preview and Run recall. Agents, projects
 * and members come from `pickerTeamId` (the active Workspace); without it those pickers stay out.
 */
export function Composer({
  level,
  value,
  onChange,
  onRun,
  busy,
  pickerTeamId,
  workspaces,
}: {
  readonly level: WorkbenchLevel;
  readonly value: ComposerState;
  readonly onChange: (next: ComposerState) => void;
  readonly onRun: (mode: "preview" | "recall") => void;
  readonly busy: boolean;
  readonly pickerTeamId: string | undefined;
  /** Site console: the Workspaces the viewer is a member of (MW-16). */
  readonly workspaces?: readonly { readonly id: string; readonly name: string }[];
}) {
  const [invalid, setInvalid] = useState<string | null>(null);
  const siteLayers = level === "site" && value.workspace === SITE_LAYERS;
  const set = (change: Partial<ComposerState>) => onChange({ ...value, ...change });
  const run = (mode: "preview" | "recall") => {
    if (value.prompt.trim() === "") {
      setInvalid("Type a prompt to preview.");
      document.getElementById(PROMPT_ID)?.focus();
      return;
    }
    setInvalid(null);
    onRun(mode);
  };
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    run("preview");
  };

  return (
    <form aria-label="Preview memories" onSubmit={submit} className="flex flex-col gap-3">
      {value.sourceRunId !== null && (
        <p className="m-0 flex flex-wrap items-center gap-2 text-sm">
          <span>
            {value.sourceLost
              ? "Your message couldn't be loaded; type a prompt or run without one. Its conversation's title, earlier messages and the memories it was given still count."
              : "Started from your message: its conversation's title, earlier messages and the memories it was given count as they are now."}
          </span>
          <Button size="sm" onClick={() => set({ sourceRunId: null, sourceLost: false })}>
            Use the prompt alone
          </Button>
        </p>
      )}
      <Field
        id={PROMPT_ID}
        label="Prompt"
        required
        error={invalid ?? undefined}
        hint={
          value.sourceRunId === null && level === "me"
            ? "The message the agent would get, in a new conversation. To start from a message you sent, choose Why these memories? on its answer."
            : "The message the agent would get."
        }
      >
        <Textarea
          value={value.prompt}
          maxLength={PROMPT_MAX_CHARS}
          onChange={(e) => set({ prompt: e.target.value })}
        />
      </Field>
      {level === "site" && workspaces !== undefined && (
        <Field
          label="Workspace"
          hint="Only workspaces you are a member of. Site layers only: Policy and Site memories, what every workspace gets from the Site."
        >
          <Select value={value.workspace} onChange={(e) => set({ workspace: e.target.value })}>
            {workspaces.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
            <option value={SITE_LAYERS}>Site layers only</option>
          </Select>
        </Field>
      )}
      {siteLayers ? (
        <p className="m-0 text-sm text-console-muted">
          Site layers only uses keyword search: meaning search needs a workspace.
        </p>
      ) : (
        pickerTeamId !== undefined && (
          <Pickers level={level} teamId={pickerTeamId} value={value} set={set} />
        )
      )}
      {!siteLayers && pickerTeamId === undefined && level === "site" && (
        <p className="m-0 text-sm text-console-muted">
          Agents, projects and one member&apos;s view are offered for your active workspace.
        </p>
      )}
      <div className="flex flex-wrap items-end gap-4">
        <Field label="Budget" hint="For this preview only.">
          <Select value={value.budgetKib} onChange={(e) => set({ budgetKib: e.target.value })}>
            <option value="">The Site&apos;s budget</option>
            {BUDGETS.map((k) => (
              <option key={k} value={String(k)}>
                {k} KiB
              </option>
            ))}
          </Select>
        </Field>
        {!siteLayers && (
          <Checkbox
            label="Wait for meaning search"
            hint="A run waits 45 ms for it; wait longer to see what a slow model would add."
            checked={value.waitForVectors}
            onChange={(e) => set({ waitForVectors: e.target.checked })}
          />
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary" disabled={busy} aria-busy={busy || undefined}>
          Preview
        </Button>
        <Button disabled={busy} onClick={() => run("recall")}>
          Run recall
        </Button>
      </div>
    </form>
  );
}

function Pickers({
  level,
  teamId,
  value,
  set,
}: {
  readonly level: WorkbenchLevel;
  readonly teamId: string;
  readonly value: ComposerState;
  readonly set: (change: Partial<ComposerState>) => void;
}) {
  const agents = useResource(() => listPreviewAgents(teamId, level === "me"));
  const projects = useResource(() => createProjectsApi(teamId).list(false));
  return (
    <>
      <div className="flex flex-wrap gap-4">
        <Field label="Agent" hint="Its Memory setting applies.">
          <Select value={value.agent} onChange={(e) => set({ agent: e.target.value })}>
            <option value="">No agent (notes and memories)</option>
            {agents.state.status === "ready" &&
              agents.state.data.map((a) => (
                <option key={a.key} value={a.key}>
                  {a.name}
                </option>
              ))}
          </Select>
        </Field>
        <Field label="Project" hint="A new conversation in this project.">
          <Select value={value.projectId} onChange={(e) => set({ projectId: e.target.value })}>
            <option value="">No project</option>
            {projects.state.status === "ready" &&
              projects.state.data.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
          </Select>
        </Field>
      </div>
      {level !== "me" && <ViewpointPicker teamId={teamId} value={value} set={set} />}
    </>
  );
}

/** The toggle (MW-3, MW-7): all members, or one member's role and project access. */
function ViewpointPicker({
  teamId,
  value,
  set,
}: {
  readonly teamId: string;
  readonly value: ComposerState;
  readonly set: (change: Partial<ComposerState>) => void;
}) {
  const members = useResource(() => listTeamMembers(teamId));
  return (
    <ChoiceGroup
      legend="Whose view"
      hint="Personal memories and notes are never shown here, only counted. Each member sees their own in My memory."
    >
      <Radio
        name="workbench-viewpoint"
        label="All members"
        checked={value.viewpoint === "all_members"}
        onChange={() => set({ viewpoint: "all_members" })}
      />
      <Radio
        name="workbench-viewpoint"
        label="A member"
        checked={value.viewpoint === "member"}
        onChange={() => set({ viewpoint: "member" })}
      />
      {value.viewpoint === "member" && (
        <Field label="Member">
          <Select value={value.memberId} onChange={(e) => set({ memberId: e.target.value })}>
            <option value="">Choose a member</option>
            {members.state.status === "ready" &&
              members.state.data.map((m) => (
                <option key={m.userId} value={m.userId}>
                  {m.name || m.email}
                </option>
              ))}
          </Select>
        </Field>
      )}
    </ChoiceGroup>
  );
}
