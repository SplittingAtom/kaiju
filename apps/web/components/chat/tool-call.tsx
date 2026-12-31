"use client";

import { SideLine, type SideOpen } from "../apps/app-side-line";
import { ToolCardApp } from "../apps/tool-card-app";
import { useAuiState, type ToolCallMessagePartProps } from "@assistant-ui/react";
import {
  BanIcon,
  CheckIcon,
  CircleAlertIcon,
  CircleSlashIcon,
  ClockIcon,
  LoaderIcon,
} from "lucide-react";
import { REMEMBER_SCOPE_LABELS } from "@kaiju/protocol";
import { useEffect, useState, type ComponentType, type ReactNode } from "react";
import { noteUnknownInput } from "../../lib/build/build-watcher";
import { isKnownToolName } from "../../lib/build/known-tools";
import { inputSummary } from "../../lib/chat/history";
import type { LiveRun, ToolActivity } from "../../lib/chat/live";
import { clockOffset } from "../../lib/chat/tool-clock";
import { ToolProgress } from "./tool-progress";
import { ToolCardTask } from "./thread-tasks";
import type { KaijuMessageMeta } from "../../lib/chat/tree";
import { cn } from "../../lib/utils";
import { toneClass, type StatusTone } from "../ui/status";
import { ARTIFACT_TOOL_NAMES, artifactIdFromToolResult } from "../../lib/chat/artifacts";
import { OpenArtifactButton } from "./canvas-panel";
import { Disclosure, useDisclosure } from "./detail";
import { useKaijuExtras } from "./kaiju-runtime";
import { FullOutputStatus, Output, PRE, useFullOutput, type FullOutput } from "./tool-output";
import { useSkillOfToolCall } from "./skill-badge";
import { ApprovalSlot, ArtifactSlot, EgressBlocked, FileSlot } from "./slots";
import { ElicitationSlot, waitsForInput } from "./elicitation-card";
import { QuestionSlot, waitsForAnswer } from "./question-card";
import { SkillDraftCard } from "./skill-draft-card";
import { AgentDraftCard } from "./agent-draft-card";
import { EDIT_AGENT_DRAFT_TOOL } from "../../lib/agents/draft-saves";
import {
  OrbitRunCard,
  RUN_AGENT_ORBIT_TOOL,
  RUN_AGENT_SCENARIOS_TOOL,
  ScenarioRunCard,
} from "./agent-run-cards";
import { RUN_SKILL_DRAFT_EVAL_TOOL, SkillEvalCard } from "./skill-eval-card";
import { ToolElapsed } from "./tool-elapsed";
import { ApprovalMarkerRow } from "./markers";
import { Button } from "../ui/button";
import {
  nestedCallRows,
  nestedCallStandsOut,
  type NestedCallRow,
} from "../../lib/chat/nested-calls";
import { EDIT_SKILL_DRAFT_TOOL, SAVE_SKILL_DRAFT_TOOL } from "../../lib/skills/draft-tool-result";
import {
  ASK_USER_TOOL,
  CODEMODE_TOOL,
  OPEN_FILE_TOOL,
  PROPOSE_FILE_EDIT_TOOL,
  SHOW_MEMORY_ITEM_TOOL,
} from "@kaiju/protocol";
import { FileEditCard } from "../files/file-edit-card";
import { OpenFileCard } from "../files/open-file-card";
import { OpenInMemoryChip } from "./open-in-memory-chip";
import { RecallNoteLinks } from "./note-link";
import styles from "./chat.module.css";
import { isResourceTool, READ_RESOURCE_TOOL } from "../../lib/chat/resource-tools";
import type { ToolPartArtifact } from "../../lib/chat/projection/types";
import {
  ResourceChangedNote,
  ResourceListDetails,
  ResourceReadDetails,
  ResourceTitle,
  resourceTitleText,
  useResourceCall,
  type ResourceCall,
} from "./resource-card";

const NO_ACTIVITY: ToolActivity = { egressBlocked: [], artifacts: [], files: [] };

/** The card's input: a script (KOBE-1076) as the code it is, anything else as JSON. */
function shownInput(toolName: string, argsText: string | undefined, args: unknown): string {
  const code = (args as { readonly code?: unknown } | undefined)?.code;
  if (toolName === CODEMODE_TOOL && typeof code === "string") return code;
  return pretty(argsText, args);
}

function pretty(argsText: string | undefined, args: unknown): string {
  try {
    return JSON.stringify(argsText ? JSON.parse(argsText) : args, null, 2);
  } catch {
    return argsText ?? "";
  }
}

function resultText(result: unknown): string {
  if (result === undefined || result === null) return "";
  return typeof result === "string" ? result : JSON.stringify(result, null, 2);
}

export type Outcome = "denied" | "error" | "done" | "waiting" | "running" | "unfinished";

function outcomeOf(activity: ToolActivity, props: ToolCallMessagePartProps): Outcome {
  if (activity.denied) return "denied";
  const isError = props.isError ?? activity.result?.is_error ?? false;
  if (isError) return "error";
  if (props.result !== undefined || activity.result) return "done";
  return needsMember(activity) ? "waiting" : "running";
}

const waitsForApproval = (activity: ToolActivity) =>
  activity.approvalRequested !== undefined && activity.approvalResolved === undefined;

/** The call waits for the member: an approval, a connector's input request or a question. */
const needsMember = (activity: ToolActivity) =>
  waitsForApproval(activity) || waitsForInput(activity) || waitsForAnswer(activity);

const OUTCOME_LABEL: Record<Outcome, string> = {
  denied: "Denied by policy",
  error: "Failed",
  done: "Done",
  waiting: "Waiting for approval",
  running: "Running…",
  unfinished: "Did not finish",
};

/**
 * The status label; a write the server refused because the member is viewing the file
 * (KOBE-493, reason `viewed_file`) says so instead of the generic "Denied by policy".
 */
export function outcomeLabel(
  outcome: Outcome,
  denied: { readonly reasons: readonly { readonly code: string }[] } | undefined,
  /** A connector's input request waits (KOBE-986), not an approval. */
  input = false,
  /** The agent's question waits for the member's answer (KOBE-1171). */
  answer = false,
): string {
  if (outcome === "denied" && denied?.reasons.some((r) => r.code === "viewed_file")) {
    return "Not written: you're viewing this file";
  }
  if (outcome === "waiting" && input) return "Waiting for your input";
  if (outcome === "waiting" && answer) return "Waiting for your answer";
  return OUTCOME_LABEL[outcome];
}

const OUTCOME_ICON: Record<Outcome, ComponentType<{ className?: string }>> = {
  denied: BanIcon,
  error: CircleAlertIcon,
  done: CheckIcon,
  waiting: ClockIcon,
  running: LoaderIcon,
  unfinished: CircleSlashIcon,
};

/**
 * The step's status colour (KOBE-301, app/theme.css): running green with a spinning icon,
 * waiting for approval amber, failed and denied red, done a muted green check. The label and
 * icon always show too.
 */
export const OUTCOME_TONE: Record<Outcome, StatusTone> = {
  denied: "failed",
  error: "failed",
  done: "done",
  waiting: "attention",
  running: "running",
  unfinished: "done",
};

/**
 * The tool's name chip (KOBE-374): gold (app/theme.css `--kaiju-tool-badge*`), so tool use is
 * recognisable at a glance; the outcome colours stay on the step's icon and label.
 */
export const TOOL_BADGE =
  "border-tool-badge-border bg-tool-badge-bg text-tool-badge shrink-0 rounded-md border px-1.5 font-mono text-xs leading-5 font-medium";

/** A finished artifact call in an old thread: no live event, so the id comes from the result. */
function ReopenArtifact({ result }: { readonly result: unknown }) {
  const id = artifactIdFromToolResult(result);
  if (id === undefined) return null;
  return (
    <p className={styles.notice}>
      Artifact
      <OpenArtifactButton id={id} title="from this tool call" />
    </p>
  );
}

/** The result entry of a call whose output the entry list trimmed (KOBE-208), if any. */
function useFullOutputEntry(toolCallId: string): string | undefined {
  return useAuiState((s) => {
    const meta = s.message.metadata.custom as KaijuMessageMeta | undefined;
    return meta?.kind === "assistant" ? meta.fullOutputs?.[toolCallId] : undefined;
  });
}

/** The collapsed card: tool, one-line input, status and how long it took. */
function ToolCardHeader({
  toolName,
  summary,
  skill,
  resource,
  outcome,
  label,
  took,
}: {
  readonly toolName: string;
  /** The status text ({@link outcomeLabel}). */
  readonly label: string;
  readonly summary: string;
  /** The skill this call loaded (KOBE-297): "Read skill <name>" instead of tool and path. */
  readonly skill?: string | undefined;
  /** A connector resource call (KOBE-1123): "Read <name> from <connector>" instead. */
  readonly resource?: ResourceCall | undefined;
  readonly outcome: Outcome;
  /** The run time: live counter or final duration ({@link ToolElapsed}). */
  readonly took: ReactNode;
}) {
  const Icon = OUTCOME_ICON[outcome];
  const tone = toneClass(OUTCOME_TONE[outcome]);
  return (
    <>
      <Icon
        aria-hidden
        data-kaiju-outcome={outcome}
        className={cn(
          "size-4 shrink-0",
          outcome === "running" && "animate-spin motion-reduce:animate-none",
          tone,
        )}
      />
      {resource !== undefined ? (
        <ResourceTitle title={resource.title} badgeClassName={TOOL_BADGE} />
      ) : skill === undefined ? (
        <>
          <span data-kaiju-tool-badge className={TOOL_BADGE}>
            {toolName}
          </span>
          {summary !== "" && <span className="min-w-0 truncate font-mono text-xs">{summary}</span>}
        </>
      ) : (
        <>
          <span data-kaiju-tool-badge className={cn(TOOL_BADGE, "font-sans")}>
            Read skill
          </span>
          <span className="text-foreground min-w-0 truncate font-mono text-xs">{skill}</span>
        </>
      )}
      <span className={cn("ms-auto shrink-0", tone)} data-kaiju-outcome-label={outcome}>
        {label}
      </span>
      {took}
    </>
  );
}

/** The open card: the full input and output (a trimmed output is read in full). */
function ToolCardBody({
  input,
  result,
  error,
  truncated,
  full,
  retry,
  before,
}: {
  readonly input: string;
  readonly result: string;
  readonly error: boolean;
  readonly truncated: boolean;
  /** Set when the entry list trimmed the output. */
  readonly full: FullOutput | undefined;
  retry(): void;
  /** Shown above the input (KOBE-1123: what a resource call read or listed). */
  readonly before?: ReactNode;
}) {
  return (
    <>
      {before}
      <p className="text-muted-foreground m-0 text-xs font-medium">Input</p>
      <pre aria-label="Input" className={PRE}>
        {input}
      </pre>
      {full?.status === "ready" ? (
        <Output text={full.text} error={full.isError} truncated={full.truncated} />
      ) : (
        result !== "" && (
          <Output text={result} error={error} truncated={truncated || full !== undefined} />
        )
      )}
      {full && <FullOutputStatus output={full} retry={retry} />}
    </>
  );
}

/** What must not hide in the collapsed part: denials, blocked domains, approvals, artifacts. */
function ToolCardSlots({
  activity,
  toolName,
  toolCallId,
  result,
  args,
  failed,
  running,
}: {
  /** The call still runs (KOBE-985: its connector's progress shows). */
  readonly running: boolean;
  readonly activity: ToolActivity;
  readonly toolName: string;
  readonly toolCallId?: string;
  readonly result: unknown;
  /** The call's input (KOBE-484: the path `open_file` opened, after a reload). */
  readonly args?: unknown;
  /** The call failed or was denied (KOBE-463: no proposal to show). */
  readonly failed: boolean;
}) {
  return (
    <div className="px-4 pb-2 empty:hidden">
      {running && activity.progress && <ToolProgress progress={activity.progress} />}
      {activity.denied && (
        <div className={styles.denied} role="note">
          <strong>Denied by policy.</strong> The tool did not run.
          <ul>
            {activity.denied.reasons.map((reason) => (
              <li key={`${reason.stage}:${reason.code}`}>{reason.message}</li>
            ))}
          </ul>
        </div>
      )}
      {activity.ruleApplied && (
        <p className={styles.notice} role="note">
          Allowed by your rule ({REMEMBER_SCOPE_LABELS[activity.ruleApplied.scope]}). You can revoke
          it in My approvals.
        </p>
      )}
      {activity.egressBlocked.map((blocked) => (
        <EgressBlocked
          key={blocked.domain}
          payload={blocked}
          blockedAt={blocked.blockedAt}
          closeId={
            toolCallId === undefined ? undefined : `tool:${toolCallId}:egress:${blocked.domain}`
          }
        />
      ))}
      <ApprovalSlot tool={activity} />
      <ElicitationSlot tool={activity} />
      {toolName === ASK_USER_TOOL && toolCallId !== undefined && (
        <QuestionSlot toolCallId={toolCallId} args={args} result={result} />
      )}
      {activity.artifacts.map((artifact) => (
        <ArtifactSlot key={`${artifact.artifact_id}:${artifact.version}`} artifact={artifact} />
      ))}
      {activity.artifacts.length === 0 && ARTIFACT_TOOL_NAMES.has(toolName) && (
        <ReopenArtifact result={result} />
      )}
      {activity.files.map((file) => (
        <FileSlot key={file.file_id} file={file} />
      ))}
      {(toolName === SAVE_SKILL_DRAFT_TOOL || toolName === EDIT_SKILL_DRAFT_TOOL) &&
        toolCallId !== undefined && (
          <SkillDraftCard toolCallId={toolCallId} done={result !== undefined} />
        )}
      {toolName === EDIT_AGENT_DRAFT_TOOL && toolCallId !== undefined && (
        <AgentDraftCard toolCallId={toolCallId} done={result !== undefined && !failed} />
      )}
      {toolName === RUN_AGENT_SCENARIOS_TOOL && (
        <ScenarioRunCard args={args} done={result !== undefined && !failed} />
      )}
      {toolName === RUN_AGENT_ORBIT_TOOL && (
        <OrbitRunCard args={args} done={result !== undefined && !failed} />
      )}
      {toolName === RUN_SKILL_DRAFT_EVAL_TOOL && (
        <SkillEvalCard args={args} done={result !== undefined && !failed} />
      )}
      {toolName === PROPOSE_FILE_EDIT_TOOL && toolCallId !== undefined && (
        <FileEditCard
          toolCallId={toolCallId}
          live={activity.fileEdit}
          done={result !== undefined}
          failed={failed}
        />
      )}
      {toolName === OPEN_FILE_TOOL && toolCallId !== undefined && (
        <OpenFileCard
          toolCallId={toolCallId}
          live={activity.fileOpened}
          args={args}
          done={result !== undefined}
          failed={failed}
        />
      )}
      {toolName === "recall" && (
        <RecallNoteLinks result={result} done={result !== undefined} failed={failed} />
      )}
      {toolName === SHOW_MEMORY_ITEM_TOOL && (
        <OpenInMemoryChip args={args} done={result !== undefined} failed={failed} />
      )}
    </div>
  );
}

/** The card's accessible name after the tool: the skill it loaded, or the resource call. */
function cardLabelSuffix(skill: string | undefined, resource: ResourceCall | undefined): string {
  if (resource !== undefined) return `: ${resourceTitleText(resource.title)}`;
  return skill === undefined ? "" : `: skill ${skill}`;
}

/** A resource call's facts (KOBE-1123): a read's resource and what the model got, or a listing. */
function ResourceBody({
  call,
  toolName,
  result,
  failed,
  partial,
  artifact,
}: {
  readonly call: ResourceCall;
  readonly toolName: string;
  readonly result: string | undefined;
  readonly failed: boolean;
  readonly partial: boolean;
  readonly artifact: ToolPartArtifact | undefined;
}) {
  return toolName === READ_RESOURCE_TOOL ? (
    <ResourceReadDetails
      call={call}
      result={result}
      failed={failed}
      partial={partial}
      images={artifact?.images}
    />
  ) : (
    <ResourceListDetails toolName={toolName} result={result} failed={failed} />
  );
}

/**
 * The stream's clock of a call (KOBE-871), for a call that runs, waits or has its result there:
 * a denied call never ran, and a result seen only in the entries is timed by Pi's clock.
 */
function liveClock(activity: ToolActivity, outcome: Outcome) {
  const clock = activity.clock;
  if (clock === undefined || outcome === "denied") return undefined;
  return outcome === "running" || outcome === "waiting" || clock.resultAt !== undefined
    ? clock
    : undefined;
}

/** When the run ended (server time), so a call it left without a result stops counting. */
function endedAt(live: LiveRun | undefined): number | undefined {
  const ts = live?.terminal?.ts;
  if (ts === undefined) return undefined;
  const at = Date.parse(ts);
  return Number.isFinite(at) ? at : undefined;
}

/**
 * A tool call and what happened to it (spec §5.3 "tool cards", CE12): collapsed to a header of
 * tool, one-line input, status and duration; open, the full input and output (one the entry
 * list trimmed is read in full then, KOBE-208). Approval, artifact and file slots are filled by
 * KOBE-37/55/54 (`slots.tsx`) and stay outside the collapsed part.
 */
export function ToolCallCard(
  props: ToolCallMessagePartProps & {
    /** A script made this call and ended first (KOBE-1076): it shows no more as running. */
    readonly unfinished?: boolean;
  },
) {
  const extras = useKaijuExtras();
  const live = extras?.state.live;
  const activity = live?.tools[props.toolCallId] ?? NO_ACTIVITY;
  const { open, setOpen } = useDisclosure();
  // Its MCP app open in the side column: the card is one line that brings it forward (KOBE-976).
  const [side, setSide] = useState<SideOpen | null>(null);
  const fullEntry = useFullOutputEntry(props.toolCallId);
  const skill = useSkillOfToolCall(props.toolCallId)?.name;
  const resource = useResourceCall(props.toolName, props.toolCallId, props.args);
  const resourceCall = isResourceTool(props.toolName) ? resource : undefined;
  const liveMessage = useAuiState((s) => {
    const meta = s.message.metadata.custom as KaijuMessageMeta | undefined;
    return meta?.kind === "assistant" && meta.live;
  });
  const { output: full, retry } = useFullOutput(fullEntry, open);
  const own = outcomeOf(activity, props);
  const nested = nestedCallRows(
    props.toolCallId,
    live?.tools,
    (props.artifact as Partial<ToolPartArtifact> | undefined)?.nested ?? [],
    (own !== "running" && own !== "waiting") || live?.terminal !== undefined,
  );
  // A script waits when one of its calls does: the card says for what.
  const waitingCall =
    own === "running"
      ? nested
          .map((row) => live?.tools[row.toolCallId] ?? NO_ACTIVITY)
          .find((a) => a.result === undefined && !a.denied && needsMember(a))
      : undefined;
  const outcome: Outcome =
    props.unfinished === true && (own === "running" || own === "waiting")
      ? "unfinished"
      : waitingCall !== undefined
        ? "waiting"
        : own;
  const waits = waitingCall ?? activity;
  const timing = props.timing;
  // KOBE-487: a tool newer than this build renders as this generic card; check for a new build.
  useEffect(() => {
    if (!isKnownToolName(props.toolName)) noteUnknownInput();
  }, [props.toolName]);
  const took = (
    <ToolElapsed
      clock={liveClock(activity, outcome)}
      offset={clockOffset(extras?.state.live?.clock)}
      endedAt={endedAt(extras?.state.live)}
      timing={timing}
    />
  );
  const header = (
    <ToolCardHeader
      toolName={props.toolName}
      summary={inputSummary((props.args ?? {}) as Readonly<Record<string, unknown>>)}
      skill={skill}
      resource={resourceCall}
      outcome={outcome}
      label={outcomeLabel(
        outcome,
        activity.denied,
        waitsForApproval(waits) ? false : waitsForInput(waits),
        waitsForAnswer(waits),
      )}
      took={took}
    />
  );
  return (
    <section
      className="kaiju-panel border-border bg-card text-card-foreground my-1 w-full rounded-lg border text-sm whitespace-normal"
      aria-label={`Tool call ${props.toolName}${cardLabelSuffix(skill, resourceCall)}`}
    >
      <Disclosure
        open={open}
        onOpenChange={setOpen}
        headerClassName="text-muted-foreground px-3 py-2"
        bodyClassName="border-border border-t px-4 pt-2 pb-3"
        summary={header}
        header={
          side === null ? undefined : (
            <SideLine side={side} className="text-muted-foreground py-2 ps-1.5 pe-3">
              {header}
            </SideLine>
          )
        }
      >
        <ToolCardBody
          input={shownInput(props.toolName, props.argsText, props.args)}
          result={resultText(props.result) || (activity.result?.preview ?? "")}
          error={outcome === "error"}
          truncated={props.result === undefined && activity.result?.truncated === true}
          full={fullEntry === undefined ? undefined : full}
          retry={retry}
          before={
            resourceCall && (
              <ResourceBody
                call={resourceCall}
                toolName={props.toolName}
                result={typeof props.result === "string" ? props.result : undefined}
                failed={outcome === "error" || outcome === "denied"}
                partial={fullEntry !== undefined || props.result === undefined || liveMessage}
                artifact={props.artifact as ToolPartArtifact | undefined}
              />
            )
          }
        />
      </Disclosure>
      {resourceCall && (
        <div className="px-4 empty:hidden">
          <ResourceChangedNote changed={resourceCall.changed} />
        </div>
      )}
      <ToolCardSlots
        activity={activity}
        toolName={props.toolName}
        toolCallId={props.toolCallId}
        result={props.result ?? activity.result?.preview}
        args={props.args}
        failed={outcome === "error" || outcome === "denied"}
        running={outcome === "running"}
      />
      <NestedCalls rows={nested} live={live} />
      {props.toolName.startsWith("mcp__") && (
        <div className="px-4 empty:hidden">
          <ToolCardTask toolCallId={props.toolCallId} liveTask={activity.task?.task} />
        </div>
      )}
      {props.toolName.startsWith("mcp__") && (
        <ToolCardApp
          toolCallId={props.toolCallId}
          hasMarker={activity.result?.app !== undefined}
          onSide={setSide}
        />
      )}
    </section>
  );
}

/** A script with at most this many calls lists them all. */
const NESTED_SHOWN = 5;

/**
 * The calls a script made (KOBE-1076), under its card in order, each its own tool card with its
 * approval, files and outcome. A long list shows the calls that need the member or left something
 * behind; the rest open on demand.
 */
function NestedCalls({
  rows,
  live,
}: {
  readonly rows: readonly NestedCallRow[];
  readonly live: LiveRun | undefined;
}) {
  const [all, setAll] = useState(false);
  if (rows.length === 0) return null;
  const long = rows.length > NESTED_SHOWN;
  const shown =
    !long || all ? rows : rows.filter((r) => nestedCallStandsOut(live?.tools[r.toolCallId]));
  return (
    <div
      role="group"
      aria-label="Calls this script made"
      data-kaiju-nested-calls={rows.length}
      className="border-border ms-4 me-2 mb-2 border-s ps-2"
    >
      {long && (
        <Button
          type="button"
          size="xs"
          variant="ghost"
          aria-expanded={all}
          onClick={() => setAll((open) => !open)}
        >
          {all ? "Show fewer calls" : `Show all ${rows.length} calls`}
        </Button>
      )}
      {shown.map((row) => (
        <NestedCall key={row.toolCallId} row={row} />
      ))}
    </div>
  );
}

const noop = () => undefined;

function NestedCall({ row }: { readonly row: NestedCallRow }) {
  return (
    <>
      <ToolCallCard
        type="tool-call"
        toolCallId={row.toolCallId}
        toolName={row.toolName}
        args={row.args as ToolCallMessagePartProps["args"]}
        argsText={row.argsNote ?? JSON.stringify(row.args)}
        result={row.result}
        isError={row.isError}
        {...(row.durationMs === undefined
          ? {}
          : { timing: { startedAt: 0, completedAt: row.durationMs } })}
        status={{ type: "complete" }}
        addResult={noop}
        resume={noop}
        respondToApproval={() => Promise.resolve()}
        unfinished={row.unfinished}
      />
      <ApprovalMarkerRow toolCallId={row.toolCallId} />
    </>
  );
}
