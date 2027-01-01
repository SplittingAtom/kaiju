"use client";

import { slugFromName } from "@kaiju/agent-file";
import type { AgentMemorySetting } from "@kaiju/protocol";
import { lazy, Suspense, type ReactNode, type RefObject } from "react";
import {
  getAgentVersion,
  setTeamAgentMemory,
  type AgentDetail,
  type AgentEval,
  type PublishedAgent,
} from "../../../../lib/admin/api/team/agent-builder";
import type { FieldErrors } from "../../../../lib/admin/agent-builder/form-model";
import { Button, Field, Notice, Section, TextInput } from "../../../ui/console";
import { SharedCasesSummary } from "../eval-cases/shared-cases-summary";
import { AgentQuality } from "./agent-quality";
import { EvalStatus } from "./eval-status";
import { fieldError } from "./field-errors";
import { MemorySetting } from "./memory-setting";
import { OrbitExportButton } from "./orbit-export-button";
import { SkillUpdates } from "./skill-updates";
import { VersionHistory, type MemoryChange } from "./version-history";
import type { BuilderScope } from "./builder-model";

// The whole chat comes with it, so it loads when a test chat opens (KOBE-1204).
const AgentTestPane = lazy(() => import("./test-pane").then((m) => ({ default: m.AgentTestPane })));

/** The notices above the form: a roster view, an archived or suspended agent, problems, an added skill. */
export function BuilderNotices({
  agent,
  rosterVersion,
  attempted,
  problemCount,
  added,
  dirty,
}: {
  readonly agent: AgentDetail | null;
  readonly rosterVersion: number | undefined;
  readonly attempted: boolean;
  readonly problemCount: number;
  readonly added: string | undefined;
  readonly dirty: boolean;
}) {
  return (
    <>
      {rosterVersion !== undefined && (
        <Notice tone="info">
          <p>
            You&apos;re viewing v{rosterVersion}, the version this roster runs. Only its owner edits
            it; fork it from the Agents page to make your own copy.
          </p>
        </Notice>
      )}
      {agent?.archivedAt && (
        <Notice tone="warn">
          <p>This agent is archived, so it can&apos;t be changed.</p>
        </Notice>
      )}
      {agent?.status === "suspended" && (
        <Notice tone="warn">
          <p>
            This agent is suspended by a team admin, so it can&apos;t start new runs. You can still
            edit and publish it.
          </p>
        </Notice>
      )}
      {attempted && problemCount > 0 && (
        <Notice tone="error">
          <p>
            Fix {problemCount} {problemCount === 1 ? "problem" : "problems"} before saving.
          </p>
        </Notice>
      )}
      {added !== undefined && dirty && (
        <p role="status" className="text-sm text-console-muted">
          Added {added} to this agent&apos;s skills. Save the draft and publish it to use the skill.
        </p>
      )}
    </>
  );
}

/** A new agent's slug (Overview): optional, permanent, defaulted from the name. */
export function SlugField({
  name,
  slug,
  errors,
  onChange,
}: {
  readonly name: string;
  readonly slug: string;
  readonly errors: FieldErrors;
  readonly onChange: (slug: string) => void;
}) {
  return (
    <Field
      label="Slug"
      hint={`Optional and permanent. Defaults to ${slugFromName(name)}.`}
      error={fieldError(errors.slug)}
      className="my-4"
    >
      <TextInput type="text" value={slug} onChange={(e) => onChange(e.target.value)} />
    </Field>
  );
}

/** The Save / Publish row above the sections, reachable from every one of them. */
export function BuilderActions({
  agent,
  canPublish,
  dirty,
  pending,
  evaluating,
  publishButton,
  onSave,
  onPublish,
}: {
  readonly agent: AgentDetail | null;
  readonly canPublish: boolean;
  readonly dirty: boolean;
  readonly pending: boolean;
  readonly evaluating: boolean;
  readonly publishButton: RefObject<HTMLButtonElement | null>;
  readonly onSave: () => void;
  readonly onPublish: () => void;
}) {
  return (
    <div className="my-4 flex flex-wrap items-center gap-2">
      <Button variant="primary" disabled={pending} onClick={onSave}>
        {agent ? "Save draft" : "Create agent"}
      </Button>
      {canPublish && (
        <Button ref={publishButton} disabled={dirty || pending || evaluating} onClick={onPublish}>
          {evaluating ? "Evaluating…" : "Publish…"}
        </Button>
      )}
      {canPublish && dirty && (
        <span className="text-sm text-console-muted">Save your changes to publish them.</span>
      )}
      {agent && !dirty && (
        <span className="text-sm text-console-muted">
          {agent.currentVersion === null
            ? "Never published."
            : `Current version: v${agent.currentVersion}.`}
        </span>
      )}
    </div>
  );
}

/** Below the Capabilities fields: the memory setting and the team skills' newer versions. */
export function CapabilitiesExtras({
  teamId,
  agent,
  scope,
  historyKey,
  rosterView,
  canPublish,
  busy,
  onMemoryChanged,
}: {
  readonly teamId: string;
  readonly agent: AgentDetail;
  readonly scope: BuilderScope;
  readonly historyKey: number;
  readonly rosterView: boolean;
  readonly canPublish: boolean;
  /** Saving or evaluating: the memory setting waits. */
  readonly busy: boolean;
  readonly onMemoryChanged: (result: PublishedAgent, memory: AgentMemorySetting) => void;
}) {
  return (
    <>
      {!rosterView && (
        <MemorySetting
          key={`${agent.currentVersion ?? 0}:${historyKey}`}
          agentId={agent.id}
          api={{
            readVersion: (version) => getAgentVersion(teamId, agent.id, version),
            save: (memory) => setTeamAgentMemory(teamId, agent.id, memory),
          }}
          currentVersion={agent.currentVersion}
          canChange={canPublish}
          busy={busy}
          onChanged={onMemoryChanged}
        />
      )}
      {scope === "team" && agent.currentVersion !== null && (
        <SkillUpdates
          key={`${agent.currentVersion}:${historyKey}`}
          teamId={teamId}
          agentId={agent.id}
          version={agent.currentVersion}
        />
      )}
    </>
  );
}

/** Test and History before the agent exists: nothing to run or list yet. */
export function NotCreatedYet({ what }: { readonly what: "test" | "history" }) {
  return (
    <p className="my-4 text-sm text-console-muted">
      {what === "test"
        ? "Create the agent to test it: the test chat runs the saved draft."
        : "Create the agent to see its history: published versions are listed here."}
    </p>
  );
}

/**
 * The Test section (spec AB-11): where a gated Publish's Orbit evaluation stands, the test chat
 * on the saved draft, the builder's own tests (`tests`: scenarios and the dry run, KOBE-1039),
 * then ratings and shared eval cases.
 */
export function TestSection({
  teamId,
  agent,
  scope,
  rosterView,
  readOnly,
  canPublish,
  dirty,
  testing,
  evalStarted,
  onTestingChange,
  onEvaluatingChange,
  onEvalFinished,
  onRetryPublish,
  onTestThread,
  tests,
}: {
  readonly teamId: string;
  readonly agent: AgentDetail;
  readonly scope: BuilderScope;
  readonly rosterView: boolean;
  readonly readOnly: boolean;
  readonly canPublish: boolean;
  readonly dirty: boolean;
  readonly testing: boolean;
  readonly evalStarted: AgentEval | null;
  readonly onTestingChange: (testing: boolean) => void;
  readonly onEvaluatingChange: (evaluating: boolean) => void;
  readonly onEvalFinished: (finished: AgentEval) => unknown;
  readonly onRetryPublish: () => void;
  /** The open test chat's conversation id (Save as scenario). */
  readonly onTestThread?: ((threadId: string | undefined) => void) | undefined;
  /** Scenarios, dry run and Orbit, for those who may edit the agent. */
  readonly tests?: ReactNode;
}) {
  return (
    <>
      {!agent.archivedAt && !rosterView && (
        <EvalStatus
          teamId={teamId}
          agentId={agent.id}
          started={evalStarted}
          canRetry={canPublish && !dirty}
          onActiveChange={onEvaluatingChange}
          onFinished={(finished) => void onEvalFinished(finished)}
          onRetry={onRetryPublish}
        />
      )}
      {!readOnly && (
        <Section
          id="test-chat-heading"
          title="Test chat"
          description={`Chat with the unpublished draft as last saved${dirty ? " (save your edits first)" : ""}. It runs with the same policy, approvals and budgets as a published agent.`}
        >
          {testing ? (
            <>
              <Suspense fallback={<p role="status">Loading the test chat…</p>}>
                <AgentTestPane
                  key={agent.id}
                  teamId={teamId}
                  agentId={agent.id}
                  onThreadChange={onTestThread}
                />
              </Suspense>
              <Button onClick={() => onTestingChange(false)}>Close test chat</Button>
            </>
          ) : (
            <Button onClick={() => onTestingChange(true)}>Test chat</Button>
          )}
        </Section>
      )}
      {tests}
      {readOnly && rosterView && (
        <p className="my-4 text-sm text-console-muted">Only the agent&apos;s owner tests it.</p>
      )}
      {!rosterView && <AgentQuality teamId={teamId} agentId={agent.id} />}
      {!rosterView && <SharedCasesSummary teamId={teamId} agentId={agent.id} scope={scope} />}
    </>
  );
}

/** The History section (spec AB-11): published versions (view, restore) and the Orbit export. */
export function HistorySection({
  teamId,
  agent,
  historyKey,
  canExport,
  canPublish,
  restoring,
  onRestore,
}: {
  readonly teamId: string;
  readonly agent: AgentDetail;
  readonly historyKey: number;
  readonly canExport: boolean;
  readonly canPublish: boolean;
  readonly restoring: boolean;
  readonly onRestore: (
    version: number,
    trigger: HTMLElement | null,
    memory?: MemoryChange,
  ) => unknown;
}) {
  return (
    <>
      {canExport && agent.currentVersion !== null && (
        <div className="my-4 flex flex-wrap items-center gap-2">
          <OrbitExportButton
            teamId={teamId}
            agentId={agent.id}
            agentSlug={agent.slug}
            version={agent.currentVersion}
          />
          <span className="text-sm text-console-muted">
            Downloads v{agent.currentVersion} as Orbit YAML for safety evaluation.
          </span>
        </div>
      )}
      <VersionHistory
        key={historyKey}
        teamId={teamId}
        agentId={agent.id}
        currentVersion={agent.currentVersion}
        agentSlug={agent.slug}
        canExport={canExport}
        canRestore={canPublish}
        restoring={restoring}
        onRestore={(v, trigger, memory) => void onRestore(v, trigger, memory)}
      />
    </>
  );
}
