import type { KaijuEventPayload, KaijuEventType } from "../events.js";
import type { AskAnswers, AskQuestion } from "../ask-user.js";
import type { PolicyReason } from "../policy.js";
import type {
  AskCreateFrame,
  AskCreateResultFrame,
  AskPollFrame,
  AskPollResultFrame,
} from "../sandbox-wire/ask-frames.js";
import { EXAMPLE_IDS } from "./ids.js";

const reason: PolicyReason = {
  code: "risk_write",
  stage: "risk_class",
  message: "Writes to Jira need your approval",
};

/** The `ask_user` example of docs/specs/ask-user.md §4 (KOBE-1167), defaults applied. */
const ASK_QUESTIONS_EXAMPLE: AskQuestion[] = [
  {
    id: "region",
    prompt: "Which region?",
    hint: "Data is copied there",
    kind: "single",
    required: true,
    options: [
      { value: "eu", label: "EU", description: "Frankfurt" },
      { value: "us", label: "US", description: "Virginia" },
    ],
    allow_other: true,
  },
  {
    id: "tables",
    prompt: "Which tables?",
    kind: "multi",
    required: true,
    options: [
      { value: "a", label: "Orders" },
      { value: "b", label: "Customers" },
      { value: "c", label: "Invoices" },
    ],
    allow_other: true,
    min: 1,
    max: 2,
  },
  { id: "confirm", prompt: "Overwrite last month's report?", kind: "yes_no", required: true },
  {
    id: "note",
    prompt: "Anything the report should mention?",
    kind: "text",
    required: false,
    multiline: true,
    max_length: 500,
  },
];
const ASK_ANSWERS_EXAMPLE: AskAnswers = {
  region: { choice: "eu" },
  tables: { choices: ["a"], other: "c_v2" },
  confirm: { value: true },
  note: { skipped: true },
};

/** One valid payload per event type: contract documentation and fixtures for consumers' tests. */
export const EVENT_PAYLOAD_EXAMPLES: { readonly [T in KaijuEventType]: KaijuEventPayload<T> } = {
  "run.queued": {
    thread_id: EXAMPLE_IDS.thread,
    trigger: "user",
    queue_pos: 1,
    user_entry_id: "a1b2c3d4",
  },
  "run.started": {
    thread_id: EXAMPLE_IDS.thread,
    agent_id: EXAMPLE_IDS.agent,
    agent_version: 3,
    model: "smart",
  },
  "sandbox.waking": { reason: "hibernated" },
  "text.delta": { message_id: "msg_1", content_index: 0, delta: "Here is the chart" },
  "reasoning.delta": { message_id: "msg_1", content_index: 1, delta: "Thinking…" },
  "tool.call": {
    tool_call_id: "tc_9",
    tool: "mcp__jira__create_issue",
    input: { project: "OPS", summary: "Disk full" },
    risk: "write",
  },
  "tool.progress": {
    tool_call_id: "tc_9",
    tool: "mcp__jira__create_issue",
    progress: 3,
    total: 10,
    message: "Indexing issues",
  },
  "tool.task": {
    tool_call_id: "tc_9",
    tool: "mcp__jira__create_issue",
    task: "7d7c5b0e-1f43-4a39-9b52-2f1f3c0a9e11",
    state: "working",
  },
  "tool.result": {
    tool_call_id: "tc_9",
    tool: "mcp__jira__create_issue",
    is_error: false,
    preview: "OPS-12",
    truncated: false,
  },
  "approval.requested": {
    approval_id: EXAMPLE_IDS.approval,
    tool_call_id: "tc_9",
    tool: "mcp__jira__create_issue",
    input: { project: "OPS", summary: "Disk full" },
    risk: "write",
    reasons: [reason],
    expires_at: "2026-10-01T22:15:00Z",
  },
  "approval.resolved": {
    approval_id: EXAMPLE_IDS.approval,
    tool_call_id: "tc_9",
    decision: "allowed",
    cause: "user",
    decided_by: EXAMPLE_IDS.user,
    remembered: false,
  },
  "elicitation.requested": {
    elicitation_id: EXAMPLE_IDS.elicitation,
    tool_call_id: "tc_9",
    tool: "mcp__jira__create_issue",
    connector: "jira",
    mode: "form",
    message: "Which priority should the issue have?",
    fields: [
      {
        name: "priority",
        kind: "select",
        title: "Priority",
        required: true,
        options: [
          { value: "high", label: "High" },
          { value: "low", label: "Low" },
        ],
      },
    ],
    expires_at: "2026-10-01T21:25:00Z",
  },
  "elicitation.resolved": {
    elicitation_id: EXAMPLE_IDS.elicitation,
    tool_call_id: "tc_9",
    tool: "mcp__jira__create_issue",
    connector: "jira",
    action: "accept",
    by: "member",
    decided_by: EXAMPLE_IDS.user,
  },
  "ask.requested": {
    question_id: EXAMPLE_IDS.question,
    tool_call_id: "tc_12",
    title: "Set up the report",
    questions: ASK_QUESTIONS_EXAMPLE,
    expires_at: "2026-12-30T10:30:00Z",
  },
  "ask.resolved": {
    question_id: EXAMPLE_IDS.question,
    tool_call_id: "tc_12",
    status: "answered",
    by: "member",
    decided_by: EXAMPLE_IDS.user,
    answers: ASK_ANSWERS_EXAMPLE,
  },
  "policy.denied": {
    tool_call_id: "tc_10",
    tool: "bash",
    reasons: [{ ...reason, code: "team_deny_rule", stage: "team_deny" }],
  },
  "policy.rule_applied": {
    tool_call_id: "tc_11",
    tool: "bash",
    rule_id: EXAMPLE_IDS.approval,
    scope: "thread",
  },
  "context.omitted": {
    items: [
      { kind: "connector", name: "github", reason: "not_user_connected" },
      { kind: "skill", name: "sql-helper", reason: "blocklisted" },
    ],
  },
  "egress.blocked": { domain: "pypi.org", request_access: true, reason: "not_enabled" },
  "steer.applied": { entry_id: "e5f6a7b8", content: "Use a bar chart instead" },
  "memory.updated": {
    scope: "user",
    memory_doc_id: EXAMPLE_IDS.memory,
    path: "MEMORY.md",
    version: 4,
    previous_version: 3,
  },
  "artifact.created": {
    artifact_id: EXAMPLE_IDS.artifact,
    tool_call_id: "tc_11",
    kind: "html",
    title: "Sales by month",
    version: 1,
  },
  "artifact.updated": { artifact_id: EXAMPLE_IDS.artifact, version: 2 },
  "file.shared": {
    file_id: EXAMPLE_IDS.file,
    name: "report.docx",
    size: 48_213,
    mime_type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  },
  "skill.draft_saved": {
    tool_call_id: "call_7",
    draft_id: "7a1e2b3c-4d5e-4f60-8a71-92b3c4d5e6f7",
    name: "close-helper",
    created: true,
  },
  "agent.draft_saved": {
    tool_call_id: "call_7a",
    agent_id: "8b2f3c4d-5e6f-4a70-8b81-a2c3d4e5f607",
    name: "Close helper",
    status: "created",
  },
  "file.edit_proposed": {
    tool_call_id: "call_8",
    path: "notes/plan.md",
    base_sha256: "a".repeat(64),
    content: "# Plan\n\nShip it.\n",
    summary: "Adds the plan's last step",
  },
  "file.opened": { tool_call_id: "call_9", path: "notes/plan.md" },
  "notebook.started": {
    exec_id: "9b2f6a1e-3c4d-4e5f-8a6b-7c8d9e0f1a2b",
    origin: "user",
    path: "analysis.ipynb",
    cell_id: "cell-1",
  },
  "notebook.output": {
    exec_id: "9b2f6a1e-3c4d-4e5f-8a6b-7c8d9e0f1a2b",
    index: 0,
    output: { output_type: "stream", name: "stdout", text: "2\n" },
  },
  "notebook.finished": {
    exec_id: "9b2f6a1e-3c4d-4e5f-8a6b-7c8d9e0f1a2b",
    status: "ok",
    execution_count: 1,
    outputs: 1,
    truncated: false,
    saved: { path: "analysis.ipynb", sha256: "b".repeat(64) },
  },
  "entry.committed": {
    entry_id: "b2c3d4e5",
    parent_id: "a1b2c3d4",
    entry_type: "message",
    message_id: "msg_1",
    payload: {
      type: "message",
      id: "b2c3d4e5",
      parentId: "a1b2c3d4",
      message: { role: "assistant" },
    },
  },
  "run.completed": {
    leaf_entry_id: "b2c3d4e5",
    usage: { input: 1200, output: 340, cache_read: 0, cache_write: 0, cost_usd: 0.0123 },
  },
  "run.failed": { error: { code: "provider_error", message: "Model provider returned 529" } },
  "run.interrupted": { reason: "sandbox_lost", last_entry_id: "b2c3d4e5", retryable: true },
  "run.budget_stopped": { scope: "team", message: "Team budget reached" },
  "thread.skill_updated": {
    thread_id: EXAMPLE_IDS.thread,
    skills: [{ name: "xlsx", from: "1.4.2", to: "1.4.3" }],
  },
  "thread.updated": { thread_id: EXAMPLE_IDS.thread, title: "Quarterly revenue by region" },
  "thread.suggestions": {
    thread_id: EXAMPLE_IDS.thread,
    suggestions: ["Break it down by month", "Compare with last year", "Chart the top five"],
  },
  "memory.pass.progress": {
    pass_id: EXAMPLE_IDS.pass,
    thread_id: EXAMPLE_IDS.thread,
    stage: "extracting",
    entries: 42,
  },
  "memory.pass.completed": {
    pass_id: EXAMPLE_IDS.pass,
    thread_id: EXAMPLE_IDS.thread,
    candidates: 3,
    dropped: 1,
    skill_hints: 0,
  },
  "memory.pass.failed": {
    pass_id: EXAMPLE_IDS.pass,
    thread_id: EXAMPLE_IDS.thread,
    code: "learning_model_unavailable",
    message: "No learning model is enabled for this Workspace.",
    retryable: false,
  },
};

/** `ask_user` sandbox-wire frames (KOBE-1167, sandbox-wire/ask-frames.ts): one of each kind. */
export const ASK_FRAME_EXAMPLES: {
  readonly "ask.create": AskCreateFrame;
  readonly "ask.create_result": readonly AskCreateResultFrame[];
  readonly "ask.poll": AskPollFrame;
  readonly "ask.poll_result": readonly AskPollResultFrame[];
} = {
  "ask.create": {
    v: 1,
    type: "ask.create",
    request_id: "rq_1",
    run_id: EXAMPLE_IDS.run,
    thread_id: EXAMPLE_IDS.thread,
    tool_call_id: "tc_12",
    tool: "ask_user",
    input: { title: "Set up the report", questions: ASK_QUESTIONS_EXAMPLE },
  },
  "ask.create_result": [
    {
      v: 1,
      type: "ask.create_result",
      request_id: "rq_1",
      ok: true,
      op: "ask_waiting",
      question_id: EXAMPLE_IDS.question,
      expires_at: "2026-12-30T10:30:00Z",
    },
    {
      v: 1,
      type: "ask.create_result",
      request_id: "rq_1",
      ok: true,
      op: "ask_result",
      question_id: EXAMPLE_IDS.question,
      result: { status: "declined", reason: "unattended" },
    },
    {
      v: 1,
      type: "ask.create_result",
      request_id: "rq_1",
      ok: false,
      error: { code: "invalid_request", message: "question ids must be unique" },
    },
  ],
  "ask.poll": {
    v: 1,
    type: "ask.poll",
    request_id: "rq_2",
    run_id: EXAMPLE_IDS.run,
    thread_id: EXAMPLE_IDS.thread,
    tool_call_id: "tc_12",
    question_id: EXAMPLE_IDS.question,
  },
  "ask.poll_result": [
    {
      v: 1,
      type: "ask.poll_result",
      request_id: "rq_2",
      ok: true,
      op: "ask_waiting",
      question_id: EXAMPLE_IDS.question,
      expires_at: "2026-12-30T10:30:00Z",
    },
    {
      v: 1,
      type: "ask.poll_result",
      request_id: "rq_2",
      ok: true,
      op: "ask_result",
      question_id: EXAMPLE_IDS.question,
      result: { status: "answered", answers: ASK_ANSWERS_EXAMPLE },
    },
    {
      v: 1,
      type: "ask.poll_result",
      request_id: "rq_2",
      ok: true,
      op: "ask_result",
      question_id: EXAMPLE_IDS.question,
      result: { status: "timed_out", waited_s: 1800 },
    },
  ],
};
