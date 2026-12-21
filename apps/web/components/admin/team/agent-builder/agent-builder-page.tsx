"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  createTeamAgent,
  getTeamAgent,
  isEvalStarted,
  rollbackTeamAgent,
  saveTeamAgent,
  type AgentDetail,
  type AgentEval,
  type PublishedAgent,
} from "../../../../lib/admin/api/team/agent-builder";
import type { AgentMemorySetting } from "@kaiju/protocol";
import {
  firstSectionWithError,
  type EditorSection,
} from "../../../../lib/admin/agent-builder/form-model";
import { PageHeader, useConfirm, useUnsavedChanges } from "../../../ui/console";
import { useTeamAccess } from "../../console-context";
import { MutationStatus } from "../../error-notice";
import { ResourceView } from "../../parts";
import { useMutation, useResource } from "../../use-resource";
import { AgentEditor } from "./agent-editor";
import { PublishFlow } from "./builder-lifecycle";
import {
  baselineOf,
  HOME,
  restoreNotes,
  useBuilderErrors,
  withSkill,
  type BuilderScope,
} from "./builder-model";
import {
  BuilderActions,
  BuilderNotices,
  CapabilitiesExtras,
  HistorySection,
  NotCreatedYet,
  SlugField,
  TestSection,
} from "./builder-sections";
import { DangerousBadge } from "./dangerous-badge";
import type { EditorWidth } from "./editor-layout";
import { MEMORY_SETTING_LABELS } from "./memory-setting";
import type { MemoryChange } from "./version-history";
import { useNavigate } from "../../../shell/use-navigate";
import { teamDraftTarget } from "../../../../lib/agents/draft-api";
import { fieldLabel } from "../../../../lib/agents/draft-diff";
import { useDraftSync } from "./use-draft-sync";
import {
  ColumnFallback,
  ColumnHeader,
  HelperButtons,
  type ColumnFrame,
} from "../../../agents/builder/column-frame";
import { EditBesideChat } from "../../../agents/builder/beside-chat";
import { ScheduleThisAgent } from "../../../agents/builder/schedule-this-agent";
import { MakeTeamOwned, mayMakeTeamOwned } from "../../../agents/builder/make-team-owned";
import { BuilderTests } from "../../../agents/builder/builder-tests";
import { ASK_SENT } from "../../../skills/builder/ask-kaiju";
import { orbitConfirmEstimate, orbitEstimateText } from "../../../../lib/agents/orbit-api";

export type { BuilderScope };

/**
 * Create, edit and publish an agent from one page (spec D19; `/v1/agents`, KOBE-84). The same
 * builder serves personal agents in the member's own area (KOBE-97); the server decides who may
 * edit and publish and reports it as `canEdit` / `canPublish`. Its body is the shared agent editor
 * (KOBE-1031, AB-12): full width here, column width beside a chat.
 */
export function AgentBuilderPage({
  agentId,
  scope = "team",
  addSkill,
  rosterFrom,
  width = "full",
  column,
}: {
  readonly agentId?: string;
  readonly scope?: BuilderScope;
  readonly width?: EditorWidth;
  /** Beside a chat, in the artifact column (KOBE-1035): the agent's scope comes from the server. */
  readonly column?: ColumnFrame | undefined;
  /** A skill page's "Add to agent…" (KOBE-297): the draft opens with this skill added. */
  readonly addSkill?: string | undefined;
  /** The roster a View was opened from (`?from=site`, KOBE-571): which version in effect shows. */
  readonly rosterFrom?: "team" | "site" | undefined;
}) {
  const teamId = useTeamAccess().team.id;
  return agentId ? (
    <ExistingAgent
      teamId={teamId}
      agentId={agentId}
      scope={scope}
      addSkill={addSkill}
      rosterFrom={rosterFrom}
      width={column ? "column" : width}
      column={column}
    />
  ) : (
    <Builder teamId={teamId} initial={null} scope={scope} width={width} />
  );
}

function ExistingAgent({
  teamId,
  agentId,
  scope,
  addSkill,
  rosterFrom,
  width,
  column,
}: {
  readonly teamId: string;
  readonly agentId: string;
  readonly scope: BuilderScope;
  readonly addSkill?: string | undefined;
  readonly rosterFrom?: "team" | "site" | undefined;
  readonly width: EditorWidth;
  readonly column?: ColumnFrame | undefined;
}) {
  const { state } = useResource(() => getTeamAgent(teamId, agentId, rosterFrom));
  if (column && state.status !== "ready")
    return <ColumnFallback frame={column} error={state.status === "error" ? state.error : null} />;
  if (state.status !== "ready") {
    // Loading or refused: the way back stays on the page.
    return (
      <>
        <BackLink scope={scope} />
        <ResourceView state={state} label="agent">
          {() => null}
        </ResourceView>
      </>
    );
  }
  const agent = state.data.agent;
  return (
    <Builder
      teamId={teamId}
      initial={agent}
      // Beside a chat the server's scope decides (spec §11 choice 12).
      scope={column ? (agent.scope === "team" ? "team" : "personal") : scope}
      addSkill={addSkill}
      width={width}
      column={column}
    />
  );
}

function BackLink({ scope }: { readonly scope: BuilderScope }) {
  const home = HOME[scope];
  return (
    <p className="m-0 mb-1 text-sm">
      <Link href={home.list}>{home.back}</Link>
    </p>
  );
}

function Builder({
  teamId,
  initial,
  scope,
  addSkill,
  width,
  column,
}: {
  readonly teamId: string;
  readonly initial: AgentDetail | null;
  readonly scope: BuilderScope;
  readonly addSkill?: string | undefined;
  readonly width: EditorWidth;
  readonly column?: ColumnFrame | undefined;
}) {
  const home = HOME[scope];
  const access = useTeamAccess();
  const viewerId = access.user.id;
  const [agent, setAgent] = useState(initial);
  const [baseline, setBaseline] = useState(() => baselineOf(initial));
  const [form, setForm] = useState(() =>
    initial?.canEdit && !initial.archivedAt ? withSkill(baseline.form, addSkill) : baseline.form,
  );
  const added = form.skills !== baseline.form.skills ? addSkill : undefined;
  const [prompt, setPrompt] = useState(baseline.prompt);
  const [memory, setMemory] = useState(baseline.memory);
  const [slug, setSlug] = useState("");
  // A skill page's "Add to agent…" opens where the skill was added (Capabilities).
  const [section, setSection] = useState<EditorSection>(
    added === undefined ? "overview" : "capabilities",
  );
  const [attempted, setAttempted] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [published, setPublished] = useState<string | null>(null);
  const [historyKey, setHistoryKey] = useState(0);
  const [testing, setTesting] = useState(false);
  // The open test chat's conversation (Save as scenario, KOBE-1039).
  const [testThread, setTestThread] = useState<string | null>(null);
  // Scenarios and the dry run load once the Test section has been opened.
  const [testOpened, setTestOpened] = useState(false);
  if (section === "test" && !testOpened) setTestOpened(true);
  // KOBE-93: the Orbit eval a Publish started (the draft is "evaluating" until it ends).
  const [evalStarted, setEvalStarted] = useState<AgentEval | null>(null);
  const [evaluating, setEvaluating] = useState(false);
  const mutation = useMutation();
  // A new agent opens at its own address, inside the panel (KOBE-452): no page load.
  const navigate = useNavigate();
  const [confirm, confirmDialog] = useConfirm();
  const publishButton = useRef<HTMLButtonElement>(null);

  const readOnly = agent !== null && (!agent.canEdit || Boolean(agent.archivedAt));
  const { validation, slugErrors, errors, problemCount } = useBuilderErrors(
    form,
    prompt,
    agent,
    slug,
    attempted,
  );
  const dirty = JSON.stringify({ form, prompt, memory }) !== JSON.stringify(baseline);
  // In its panel (KOBE-452), closing asks while the form has edits not saved.
  useUnsavedChanges(dirty);

  function apply(next: AgentDetail, notice?: string) {
    const fresh = baselineOf(next);
    setAgent(next);
    setBaseline(fresh);
    setForm(fresh.form);
    setPrompt(fresh.prompt);
    setMemory(fresh.memory);
    setAttempted(false);
    if (notice !== undefined) setPublished(notice);
  }

  // The live draft (KOBE-1031): only for an agent this member edits here (not a roster view).
  const liveId =
    agent && agent.canEdit && !agent.archivedAt && agent.versionInEffect === undefined
      ? agent.id
      : null;
  const target = useMemo(() => (liveId ? teamDraftTarget(teamId, liveId) : null), [teamId, liveId]);
  const sync = useDraftSync({
    target,
    agent,
    viewerId,
    form,
    prompt,
    memory,
    dirty,
    read: async () => {
      if (!agent) return null;
      const res = await getTeamAgent(teamId, agent.id);
      return res.ok ? res.data.agent : null;
    },
    apply,
    edit: (next) => {
      setForm(next.form);
      setPrompt(next.prompt);
      setMemory(next.memory);
    },
  });

  const agentChanges = useSheetChanges(sync.latest, column);
  const [askNote, setAskNote] = useState<string | null>(null);
  const helpers = (section: "instructions" | "capabilities" | "test") =>
    column?.ask && agent && !readOnly ? (
      <HelperButtons
        section={section}
        agent={agent}
        ask={column.ask}
        onAsked={(ok) =>
          setAskNote(
            ok
              ? ASK_SENT
              : "The chat box of this conversation isn't available (open the conversation, or you can only read it).",
          )
        }
      />
    ) : null;

  async function save() {
    setAttempted(true);
    setPublished(null);
    if (!validation.ok || slugErrors.length > 0) {
      // KOBE-476: the editor opens the section that holds the (first) field to fix.
      const fix = firstSectionWithError({
        ...(validation.ok ? {} : validation.errors),
        ...(slugErrors.length ? { slug: slugErrors } : {}),
      });
      if (fix) setSection(fix);
      return;
    }
    const body = {
      frontmatter: validation.definition.frontmatter as Record<string, unknown>,
      prompt: validation.definition.prompt,
    };
    // The draft's memory (KOBE-1030) goes only when changed; a new agent starts with none.
    const withMemory = agent && memory !== baseline.memory ? { ...body, memory } : body;
    const done = await mutation.run(
      async () => {
        const res = agent
          ? await saveTeamAgent(teamId, agent, withMemory)
          : await createTeamAgent(teamId, { ...body, slug: slug || undefined }, scope);
        if (res.ok && agent && res.data.held && res.data.held.length > 0) {
          // An agent turn holds the draft (KOBE-1030): the edits wait and apply when it ends,
          // so the form keeps them, counted as saved.
          setAgent(res.data.agent);
          setBaseline({ form, prompt, memory });
        } else if (res.ok && agent) apply(res.data.agent);
        if (res.ok && !agent) navigate(`${home.base}/${res.data.agent.id}`);
        // Someone saved first (AB-15): the current draft shows, the edits go in the conflict box.
        if (!res.ok) sync.onSaveError(res.error);
        // Only an admin may use Dangerous mode (AC1): the refusal is about Capabilities.
        if (!res.ok && res.error.code === "dangerous_mode_forbidden") setSection("capabilities");
        return res;
      },
      (data) =>
        !agent
          ? "Agent created."
          : data.held && data.held.length > 0
            ? `Kaiju is changing this draft: your changes to ${data.held.map(fieldLabel).join(", ")} apply when its turn ends.`
            : "Draft saved.",
    );
    return done;
  }

  async function restore(version: number, trigger: HTMLElement | null, memory?: MemoryChange) {
    if (!agent) return;
    // KOBE-646 (review L2): a restore brings back that version's memory setting; say so.
    const notes = restoreNotes(memory, dirty);
    const yes = await confirm(
      {
        title: `Restore version ${version} as the newest version?`,
        ...(notes.length > 0 ? { description: notes.join(" ") } : {}),
        confirmLabel: `Restore version ${version}`,
        tone: "primary",
      },
      trigger,
    );
    if (!yes) return;
    setPublished(null);
    await mutation.run(
      async () => {
        let res = await rollbackTeamAgent(teamId, agent.id, version);
        // KOBE-1038 (AB-20): a restore that needs an Orbit run shows its cost and asks first.
        const estimate = !res.ok ? orbitConfirmEstimate(res.error) : null;
        if (estimate) {
          const run = await confirm(
            {
              title: `Run Orbit to restore version ${version}?`,
              description: `Restoring it needs a passing Orbit safety check. The run costs ${orbitEstimateText(estimate)}, charged to your budget in this Workspace; the version is restored if it passes.`,
              confirmLabel: `Run Orbit (${orbitEstimateText(estimate)})`,
              tone: "primary",
            },
            trigger,
          );
          if (run) res = await rollbackTeamAgent(teamId, agent.id, version, true);
        }
        if (res.ok && !isEvalStarted(res.data)) {
          apply(res.data.agent);
          setHistoryKey((k) => k + 1);
        }
        return res;
      },
      (data) =>
        isEvalStarted(data)
          ? `Orbit is checking version ${version}; it is restored if it passes.`
          : `Restored v${version} as v${data.version.version}.`,
    );
  }

  /** An eval ended: a pass published a version, so take the server's agent and history. */
  async function evalFinished(finished: AgentEval) {
    if (finished.status !== "passed" || !agent) return;
    const res = await getTeamAgent(teamId, agent.id);
    if (res.ok) {
      apply(res.data.agent);
      setHistoryKey((k) => k + 1);
      if (finished.version !== null) setPublished(`Published v${finished.version}.`);
    }
  }

  // Publishing is its own right (the server checks `access.publish`), separate from editing.
  const canPublish = agent !== null && !readOnly && agent.canPublish === true;
  // Someone else's agent viewed from a roster (KOBE-571, AR14): its version in effect, read-only;
  // the owner's evals, ratings, cases and exports stay theirs.
  const rosterVersion = agent?.versionInEffect;
  const rosterView = rosterVersion !== undefined;
  // Exporting needs the right to read the definition, not edit rights (archived agents export too).
  const canExport = agent !== null && agent.canExport === true && !rosterView;

  const memoryChanged = (result: PublishedAgent, memory: AgentMemorySetting) => {
    apply(result.agent);
    setHistoryKey((k) => k + 1);
    setPublished(
      `Memory set to ${MEMORY_SETTING_LABELS[memory].label.toLowerCase()} in v${result.version.version}.`,
    );
  };

  const editable = agent !== null && !readOnly && !rosterView;
  return (
    <div
      data-agent-builder={column ? "" : undefined}
      className={column ? "min-h-0 flex-1 overflow-y-auto p-3" : undefined}
    >
      {column ? (
        <ColumnHeader frame={column} agent={agent} agentChanges={agentChanges} />
      ) : (
        <PageHeader
          title={agent ? agent.name : home.title}
          back={<Link href={home.list}>{home.back}</Link>}
          {...(agent && (agent.dangerous || editable)
            ? {
                actions: (
                  <>
                    {agent.dangerous && <DangerousBadge />}
                    {/* KOBE-1035 (AB-1): the same draft beside a new conversation. */}
                    {editable && <EditBesideChat agent={agent} />}
                  </>
                ),
              }
            : {})}
        />
      )}
      {askNote && (
        <p role="status" className="m-0 mb-2 text-sm">
          {askNote}
        </p>
      )}
      <BuilderNotices
        agent={agent}
        rosterVersion={rosterVersion}
        attempted={attempted}
        problemCount={problemCount}
        added={added}
        dirty={dirty}
      />
      <MutationStatus error={mutation.error} notice={published ?? mutation.notice} />
      {sync.notices}
      <AgentEditor
        width={width}
        announce={sync.announce}
        section={section}
        onSectionChange={setSection}
        form={form}
        prompt={prompt}
        errors={errors}
        readOnly={readOnly}
        onFormChange={setForm}
        onPromptChange={setPrompt}
        onSubmit={() => void save()}
        actions={
          readOnly ? undefined : (
            <BuilderActions
              agent={agent}
              canPublish={canPublish}
              dirty={dirty}
              pending={mutation.pending}
              evaluating={evaluating}
              publishButton={publishButton}
              onSave={() => void save()}
              onPublish={() => setPublishing(true)}
            />
          )
        }
        slots={{
          slugField: agent ? undefined : (
            <SlugField name={form.name} slug={slug} errors={errors} onChange={setSlug} />
          ),
          standingActions:
            agent && !rosterView && agent.currentVersion !== null && !agent.archivedAt ? (
              <ScheduleThisAgent agent={agent} />
            ) : agent &&
              !rosterView &&
              !readOnly &&
              mayMakeTeamOwned(agent, {
                userId: viewerId,
                permissions: access.permissions,
              }) ? (
              // KOBE-1045 (AB-10, 5.12): a never-published personal draft becomes the Workspace's.
              <MakeTeamOwned
                teamId={teamId}
                workspace={access.team.name}
                agent={agent}
                dirty={dirty}
                busy={mutation.pending || evaluating}
                run={(call, notice) => {
                  setPublished(null);
                  return mutation.run(call, () => notice);
                }}
                // Same id, so the editor, its live draft and an open tab carry on in place.
                onSwitched={(next) => {
                  apply(next);
                  setHistoryKey((k) => k + 1);
                }}
              />
            ) : undefined,
          instructionsTop: helpers("instructions"),
          // KOBE-1039 (5.3): select text in the prompt, Ask Kaiju to change this.
          promptAsk:
            column?.ask && agent && !readOnly
              ? { agent: { id: agent.id, name: agent.name }, ask: column.ask }
              : undefined,
          standing: agent
            ? {
                scope: agent.scope,
                currentVersion: rosterVersion ?? agent.currentVersion,
                suspended: agent.status === "suspended",
                archived: Boolean(agent.archivedAt),
                dangerous: agent.dangerous === true,
              }
            : undefined,
          capabilitiesTop: (
            <>
              {helpers("capabilities")}
              {sync.pending}
            </>
          ),
          draftMemory: agent && !rosterView ? { value: memory, onChange: setMemory } : undefined,
          capabilities: agent && (
            <>
              <CapabilitiesExtras
                teamId={teamId}
                agent={agent}
                scope={scope}
                historyKey={historyKey}
                rosterView={rosterView}
                canPublish={canPublish}
                busy={mutation.pending || evaluating}
                onMemoryChanged={memoryChanged}
              />
            </>
          ),
          test: agent ? (
            <>
              {helpers("test")}
              <TestSection
                teamId={teamId}
                agent={agent}
                scope={scope}
                rosterView={rosterView}
                readOnly={readOnly}
                canPublish={canPublish}
                dirty={dirty}
                testing={testing}
                evalStarted={evalStarted}
                onTestingChange={(on) => {
                  setTesting(on);
                  if (!on) setTestThread(null);
                }}
                onTestThread={(id) => setTestThread(id ?? null)}
                tests={
                  editable && agent.canEdit && testOpened ? (
                    <BuilderTests
                      teamId={teamId}
                      agent={agent}
                      viewerId={viewerId}
                      dirty={dirty}
                      testThreadId={testThread}
                      orbit={{ evaluating, canPublish, onPublish: () => setPublishing(true) }}
                    />
                  ) : null
                }
                onEvaluatingChange={setEvaluating}
                onEvalFinished={evalFinished}
                onRetryPublish={() => setPublishing(true)}
              />
            </>
          ) : (
            <NotCreatedYet what="test" />
          ),
          history: agent ? (
            <>
              {sync.revisions}
              <HistorySection
                teamId={teamId}
                agent={agent}
                historyKey={historyKey}
                canExport={canExport}
                canPublish={canPublish}
                restoring={mutation.pending}
                onRestore={restore}
              />
            </>
          ) : (
            <NotCreatedYet what="history" />
          ),
        }}
      />
      {agent && (
        <PublishFlow
          teamId={teamId}
          agent={agent}
          validation={validation}
          publishing={publishing}
          publishButton={publishButton}
          onPublishingChange={setPublishing}
          onEvalStarted={(started) => {
            // The evaluation is followed in Test (spec AB-11: Orbit lives there).
            setEvalStarted(started);
            setSection("test");
          }}
          onPublished={(result, notice) => {
            apply(result.agent);
            setHistoryKey((k) => k + 1);
            setPublished(notice);
          }}
        />
      )}
      {confirmDialog}
    </div>
  );
}

/**
 * Kaiju's revisions since the sheet last showed this tab (AB-22: Back to chat counts them); zero
 * beside the chat, where they show as they come.
 */
function useSheetChanges(
  latest: { readonly rev: number; readonly author: { readonly kind: string } } | null,
  column: ColumnFrame | undefined,
): number {
  const hidden = column?.sheet !== undefined && !column.sheet.shown;
  const [seen, setSeen] = useState<ReadonlySet<number>>(new Set());
  // The newest revision when the sheet was hidden: only later ones count.
  const base = useRef<number | null>(null);
  const newest = latest?.rev ?? 0;
  const byAgent = latest?.author.kind === "agent";
  useEffect(() => {
    if (!hidden) {
      base.current = null;
      setSeen((prev) => (prev.size === 0 ? prev : new Set()));
      return;
    }
    if (base.current === null) {
      base.current = newest;
      return;
    }
    if (byAgent && newest > base.current)
      setSeen((prev) => (prev.has(newest) ? prev : new Set(prev).add(newest)));
  }, [hidden, newest, byAgent]);
  return seen.size;
}
