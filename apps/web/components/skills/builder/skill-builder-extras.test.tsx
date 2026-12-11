// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { SkillEvalScorecard } from "@kaiju/protocol";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TeamAccess } from "../../../lib/admin/nav/types";
import { forbidNativeConfirm, ME, renderTeam, stubApi, TEAM } from "../../admin/testing";
import { EvalsPanel } from "../evals-panel";
import { SaveCaseForm } from "../save-test-case";
import type { DraftEditor } from "../use-draft-editor";
import { must } from "../../../lib/testing/must";
import { ASK_SENT } from "./ask-kaiju";
import { SkillBuilderTab } from "./skill-builder-tab";

/**
 * KOBE-964 (spec skill-builder SB-13): the builder's extras. The trigger test (estimate, Run with
 * what was estimated, results, stale estimate), a test exchange saved as an eval case, Improve
 * from failures and Ask Kaiju to change this (both into the conversation's composer), and axe.
 */
const BUILDER = ["team.personal.create", "team.skills.publish"];
const access = (permissions: readonly string[]): TeamAccess => ({
  console: "team",
  user: ME,
  team: TEAM,
  role: "contributor",
  permissions,
});
const SKILL_MD = [
  "---",
  "name: report-writer",
  "description: Writes reports. Use when asked.",
  "---",
  "Be brief. End with a table.",
  "",
].join("\n");
const DRAFT = {
  id: "d-1",
  name: "report-writer",
  shared: false,
  mine: true,
  owner_user_id: ME.id,
  started_from: "thread",
  parent_ref: null,
  from_conversation: true,
  co_edited: false,
  rev: 4,
  size_bytes: 100,
  file_count: 1,
  created_at: "2026-12-01T10:00:00Z",
  updated_at: "2026-12-10T10:00:00Z",
  updated_by: ME.id,
};
const FILES = [{ path: "SKILL.md", size: 80, kind: "text", updated_at: "x" }];
const HASH = (n: string) => n.repeat(64);
const ESTIMATE = (rev: number, calls = 2, prompts = 0, hash = HASH("a")) => ({
  rev,
  calls,
  prompts,
  prompts_hash: hash,
  model: "k2",
  cost_usd: 0.0021,
});
const OUTCOME = {
  rev: 4,
  model: "k2",
  generated: true,
  results: [
    { prompt: "Write the Q3 report", should_trigger: true, triggers: true, reason: "A report." },
    { prompt: "Report numbers to me", should_trigger: true, triggers: false, reason: "Vague." },
    { prompt: "Tell me a joke", should_trigger: false, triggers: false, reason: "Unrelated." },
  ],
};

class FakeEventSource {
  readyState = 1;
  onopen = null;
  onerror = null;
  addEventListener() {}
  close() {}
}

function routes(over: Record<string, unknown> = {}) {
  return stubApi({
    "GET /v1/skills/drafts/d-1": [200, { draft: DRAFT, files: FILES }],
    "GET /v1/skills/drafts/d-1/files/SKILL.md": [200, new TextEncoder().encode(SKILL_MD)],
    "GET /v1/skills/drafts/d-1/scan": [
      200,
      { rev: 4, verdict: "pass", findings: [], scripts: [], skipped: [] },
    ],
    "POST /v1/skills/drafts/d-1/trigger-test/estimate": [200, ESTIMATE(4)],
    ...over,
  } as Parameters<typeof stubApi>[0]);
}

function open(ask?: (text: string) => boolean) {
  return render(
    <SkillBuilderTab
      teamId={TEAM.id}
      draftId="d-1"
      titleId="builder-title"
      onTitle={vi.fn()}
      onClose={vi.fn()}
      ask={ask}
      loadAccess={async () => ({ ok: true, status: 200, data: access(BUILDER) })}
    />,
  );
}

const A11Y = {
  runOnly: { type: "tag" as const, values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
  rules: { "color-contrast": { enabled: false } },
};

beforeEach(() => {
  forbidNativeConfirm();
  vi.stubGlobal("EventSource", FakeEventSource);
});
afterEach(async () => {
  cleanup();
  await new Promise((resolve) => setTimeout(resolve, 20));
  vi.unstubAllGlobals();
});

describe("Trigger test (Overview)", () => {
  it("shows the estimate, runs what was estimated and marks the prompts that missed", async () => {
    const calls = routes({ "POST /v1/skills/drafts/d-1/trigger-test": [200, OUTCOME] });
    const { container } = open();
    expect(
      await screen.findByText("Less than $0.01 for 2 model calls on k2, from your budget."),
    ).toBeDefined();
    await userEvent.click(screen.getByRole("button", { name: "Run trigger test" }));
    const table = await screen.findByRole("table", { name: "Trigger test on k2" });
    const post = calls.find((c) => c.url.endsWith("/trigger-test"));
    expect(JSON.parse(String(post?.body))).toEqual({
      estimated: { rev: 4, calls: 2, prompts: 0, model: "k2", promptsHash: HASH("a") },
    });
    const missed = must(within(table).getByText("Report numbers to me").closest("tr"));
    expect(within(missed).getByText("Missed")).toBeDefined();
    expect(within(table).queryByText("False trigger")).toBeNull();
    const status = screen.getAllByRole("status").find((s) => s.textContent?.includes("Trigger"));
    expect(status?.textContent).toBe("Trigger test done. 2 of 3 as expected: 1 missed.");
    const found = await axe.run(container, A11Y);
    expect(found.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
  });

  it("sends the member's own prompts with their marks", async () => {
    const calls = routes({
      "POST /v1/skills/drafts/d-1/trigger-test": [200, { ...OUTCOME, generated: false }],
      "POST /v1/skills/drafts/d-1/trigger-test/estimate": [
        [200, ESTIMATE(4)],
        [200, ESTIMATE(4, 1, 2, HASH("b"))],
      ],
    });
    open();
    await screen.findByText(/for 2 model calls/);
    await userEvent.type(
      screen.getByLabelText("Should trigger (one prompt per line)"),
      "Write the Q3 report",
    );
    await userEvent.type(screen.getByLabelText("Near misses (one prompt per line)"), "A joke");
    await screen.findByText(/for 1 model call on k2/);
    await userEvent.click(screen.getByRole("button", { name: "Run trigger test" }));
    await screen.findByRole("table", { name: "Trigger test on k2" });
    const prompts = [
      { prompt: "Write the Q3 report", shouldTrigger: true },
      { prompt: "A joke", shouldTrigger: false },
    ];
    // The estimate is asked for the very prompts Run sends.
    const estimates = calls.filter((c) => c.url.endsWith("/estimate"));
    expect(JSON.parse(String(estimates.at(-1)?.body))).toEqual({ prompts });
    const post = calls.find((c) => c.url.endsWith("/trigger-test"));
    expect(JSON.parse(String(post?.body))).toEqual({
      prompts,
      estimated: { rev: 4, calls: 1, prompts: 2, model: "k2", promptsHash: HASH("b") },
    });
  });

  it("refuses a prompt over 500 characters in the browser, and announces a missing estimate", async () => {
    routes({
      "POST /v1/skills/drafts/d-1/trigger-test/estimate": [
        503,
        { code: "model_calls_unavailable", message: "No model gateway." },
      ],
    });
    open();
    const status = await screen.findByText(/No estimate right now: No model gateway/);
    expect(status.closest("[role=status]")).not.toBeNull();
    cleanup();
    routes();
    open();
    await screen.findByText(/for 2 model calls/);
    const field = screen.getByLabelText("Should trigger (one prompt per line)");
    fireEvent.change(field, { target: { value: "x".repeat(501) } });
    expect(await screen.findByText(/at most 500 characters/)).toBeDefined();
    expect(screen.getByRole("button", { name: "Run trigger test" }).hasAttribute("disabled")).toBe(
      true,
    );
  });

  it("on a stale estimate shows the new one and says so, with focus on the notice", async () => {
    routes({
      "POST /v1/skills/drafts/d-1/trigger-test": [
        409,
        {
          code: "estimate_stale",
          message: "The draft or the prompts changed.",
          estimate: { ...ESTIMATE(5), cost_usd: 0.25 },
        },
      ],
    });
    open();
    await screen.findByText(/for 2 model calls/);
    await userEvent.click(screen.getByRole("button", { name: "Run trigger test" }));
    const alert = await screen.findByText(
      /Review the new estimate and click Run trigger test again/,
    );
    await waitFor(() => expect(document.activeElement).toBe(alert));
    expect(
      screen.getByText("About $0.25 for 2 model calls on k2, from your budget."),
    ).toBeDefined();
    expect(screen.queryByRole("table")).toBeNull();
  });
});

describe("Ask Kaiju to change this (Files)", () => {
  it("puts a scoped request for the selected text in the conversation's composer", async () => {
    routes();
    const ask = vi.fn(() => true);
    const { container } = open(ask);
    await screen.findByRole("heading", { name: "report-writer" });
    await userEvent.click(screen.getByRole("tab", { name: "Files" }));
    const body = (await screen.findByLabelText(
      "Instructions (SKILL.md body)",
    )) as HTMLTextAreaElement;
    const button = screen.getByRole("button", { name: "Ask Kaiju to change this" });
    // Reachable by keyboard with its hint, but does nothing until text is selected.
    expect(button.hasAttribute("disabled")).toBe(false);
    expect(button.getAttribute("aria-disabled")).toBe("true");
    await userEvent.click(button);
    expect(screen.queryByLabelText("What should change?")).toBeNull();
    // A selection in another field (the name) is not the file's text.
    const name = screen.getByLabelText("Name") as HTMLInputElement;
    name.setSelectionRange(0, 3);
    fireEvent.select(name);
    expect(screen.getByText("Select text in the file first.")).toBeDefined();
    const at = body.value.indexOf("End with a table.");
    body.setSelectionRange(at, at + "End with a table.".length);
    fireEvent.select(body);
    expect(screen.getByText("17 characters of SKILL.md selected.")).toBeDefined();
    await userEvent.click(button);
    const instruction = screen.getByLabelText("What should change?");
    expect(document.activeElement).toBe(instruction);
    await userEvent.type(instruction, "End with a bulleted summary");
    const a11y = await axe.run(container, A11Y);
    expect(a11y.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
    await userEvent.click(screen.getByRole("button", { name: "Put the request in the chat" }));
    expect(ask).toHaveBeenCalledTimes(1);
    const text = (ask.mock.calls[0] as unknown as [string])[0];
    expect(text).toContain("End with a table.");
    expect(text).toContain("End with a bulleted summary");
    expect(text).toContain("SKILL.md");
    expect(screen.getByText(ASK_SENT)).toBeDefined();
    // Focus goes back to the button that opened the form.
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Ask Kaiju to change this" }),
    );
  });

  it("forgets a selection whose text is no longer in the file, and Cancel returns focus", async () => {
    routes();
    open(vi.fn(() => true));
    await screen.findByRole("heading", { name: "report-writer" });
    await userEvent.click(screen.getByRole("tab", { name: "Files" }));
    const body = (await screen.findByLabelText(
      "Instructions (SKILL.md body)",
    )) as HTMLTextAreaElement;
    const at = body.value.indexOf("End with a table.");
    body.setSelectionRange(at, at + "End with a table.".length);
    fireEvent.select(body);
    const button = screen.getByRole("button", { name: "Ask Kaiju to change this" });
    await userEvent.click(button);
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(document.activeElement).toBe(button);
    fireEvent.change(body, { target: { value: "Be brief." } });
    expect(await screen.findByText("Select text in the file first.")).toBeDefined();
    expect(button.getAttribute("aria-disabled")).toBe("true");
  });

  it("says why when the composer took nothing, focused, and is not offered without one", async () => {
    routes();
    open(() => false);
    await screen.findByRole("heading", { name: "report-writer" });
    await userEvent.click(screen.getByRole("tab", { name: "Files" }));
    const body = (await screen.findByLabelText(
      "Instructions (SKILL.md body)",
    )) as HTMLTextAreaElement;
    body.setSelectionRange(0, 8);
    fireEvent.select(body);
    await userEvent.click(screen.getByRole("button", { name: "Ask Kaiju to change this" }));
    await userEvent.type(screen.getByLabelText("What should change?"), "Shorter");
    await userEvent.click(screen.getByRole("button", { name: "Put the request in the chat" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/chat box of this conversation isn't available/);
    await waitFor(() => expect(document.activeElement).toBe(alert));
    cleanup();
    routes();
    open();
    await screen.findByRole("heading", { name: "report-writer" });
    await userEvent.click(screen.getByRole("tab", { name: "Files" }));
    await screen.findByLabelText("Instructions (SKILL.md body)");
    expect(screen.queryByRole("button", { name: "Ask Kaiju to change this" })).toBeNull();
  });
});

const GOLDEN = JSON.parse(
  readFileSync(
    join(
      import.meta.dirname,
      "../../../../../packages/protocol/src/skill-evals/fixtures/scorecard/valid-full.json",
    ),
    "utf8",
  ),
) as SkillEvalScorecard;

function fakeEditor(over: Partial<DraftEditor> = {}): DraftEditor {
  return {
    draft: { id: "d-1", name: "report-writer", rev: 4, mine: true } as DraftEditor["draft"],
    files: [{ path: "SKILL.md" }] as unknown as DraftEditor["files"],
    texts: { "SKILL.md": SKILL_MD },
    status: "saved",
    error: null,
    scan: { status: "idle" } as DraftEditor["scan"],
    edit: vi.fn(),
    open: vi.fn(async () => null),
    addFile: vi.fn(async () => null),
    removeFile: vi.fn(async () => null),
    share: vi.fn(async () => null),
    flush: vi.fn(async () => 4),
    agentTurn: false,
    revision: null,
    queuedEdits: 0,
    liveRev: null,
    replacedHeld: null,
    dismissReplaced: vi.fn(),
    ...over,
  };
}

describe("Improve from failures (Evals)", () => {
  it("lists the failing cases and why, as a request in the composer", async () => {
    const card = structuredClone(GOLDEN) as unknown as {
      details: { caseId: string; with: { status: string; checks: unknown[] } }[];
    };
    const failed = must(card.details[1]);
    failed.with.status = "failed";
    failed.with.checks = [
      { check: "contains", passed: false, reason: "no_match", detail: "Total" },
    ];
    stubApi({
      "GET /v1/skill-evals?draft_id=d-1": [
        200,
        {
          evals: [
            {
              id: "e-1",
              subject: { kind: "draft", draftId: "d-1", rev: 3 },
              packageHash: GOLDEN.packageHash,
              mode: "full",
              status: "completed",
              progress: { done: 5, total: 5 },
              scorecard: card,
              failure: null,
              startedBy: "u-1",
              startedAt: "2026-10-18T10:00:00.000Z",
              finishedAt: "2026-10-18T10:05:00.000Z",
            },
          ],
        },
      ],
    });
    const ask = vi.fn(() => true);
    renderTeam(<EvalsPanel teamId="t-1" editor={fakeEditor()} ask={ask} />);
    await userEvent.click(await screen.findByRole("button", { name: "Improve from failures" }));
    const text = (ask.mock.calls[0] as unknown as [string])[0];
    expect(text).toContain(`- ${failed.caseId}: contains failed (no_match: Total)`);
    expect(text).not.toContain(must(card.details[0]).caseId);
    expect(text).toContain("eval of revision 3");
    // The draft moved on since that eval: said next to the button.
    expect(
      screen.getByText(/This eval ran on revision 3; the draft is now at revision 4/),
    ).toBeDefined();
    expect(screen.getByText(ASK_SENT)).toBeDefined();
  });

  it("is not offered without a conversation, or when every case passed", async () => {
    stubApi({
      "GET /v1/skill-evals?draft_id=d-1": [
        200,
        {
          evals: [
            {
              id: "e-1",
              subject: { kind: "draft", draftId: "d-1", rev: 3 },
              packageHash: GOLDEN.packageHash,
              mode: "full",
              status: "completed",
              progress: { done: 5, total: 5 },
              scorecard: GOLDEN,
              failure: null,
              startedBy: "u-1",
              startedAt: "2026-10-18T10:00:00.000Z",
              finishedAt: "2026-10-18T10:05:00.000Z",
            },
          ],
        },
      ],
    });
    renderTeam(<EvalsPanel teamId="t-1" editor={fakeEditor()} ask={vi.fn(() => true)} />);
    await screen.findByLabelText("Eval of revision 3");
    expect(screen.queryByRole("button", { name: "Improve from failures" })).toBeNull();
  });
});

describe("Save a test exchange as an eval case (Test)", () => {
  it("starts from the exchange and adds the case to evals/cases.yaml through the editor", async () => {
    stubApi({});
    const ed = fakeEditor();
    const onDone = vi.fn();
    const opener = document.createElement("button");
    document.body.append(opener);
    opener.focus();
    const { container } = renderTeam(
      <SaveCaseForm
        teamId="t-1"
        editor={ed}
        exchange={{ prompt: "Write the Q3 report", answer: "Here it is.", triggered: true }}
        onDone={onDone}
      />,
    );
    const id = screen.getByLabelText("Case id") as HTMLInputElement;
    await waitFor(() => expect(document.activeElement).toBe(id));
    expect(id.value).toBe("write-the-q3-report");
    expect(
      (screen.getByRole("checkbox", { name: "The skill should be used" }) as HTMLInputElement)
        .checked,
    ).toBe(true);
    expect(
      (screen.getByLabelText("What a good answer does (judge rubric)") as HTMLTextAreaElement)
        .value,
    ).toContain("Here it is.");
    const found = await axe.run(container, A11Y);
    expect(found.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
    await userEvent.click(screen.getByRole("button", { name: "Add to evals/cases.yaml" }));
    expect(ed.addFile).toHaveBeenCalledWith("evals/cases.yaml");
    const [path, text] = vi.mocked(ed.edit).mock.calls[0] ?? [];
    expect(path).toBe("evals/cases.yaml");
    expect(text).toContain("id: write-the-q3-report");
    expect(text).toContain("judge:");
    expect(onDone).toHaveBeenCalledWith("Added the case write-the-q3-report to evals/cases.yaml.");
    // Focus goes back to the answer's Save as eval case.
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });

  it("says a case added during the agent's turn is held, and shows why a stopped editor can't add", async () => {
    stubApi({});
    const held = fakeEditor({ agentTurn: true });
    const onDone = vi.fn();
    renderTeam(
      <SaveCaseForm
        teamId="t-1"
        editor={held}
        exchange={{ prompt: "Write the Q3 report", answer: "x", triggered: true }}
        onDone={onDone}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: "Add to evals/cases.yaml" }));
    expect(onDone).toHaveBeenCalledWith(
      "The case write-the-q3-report is saved and held until the agent's turn ends.",
    );
    cleanup();
    const stopped = fakeEditor({
      status: "conflict",
      error: {
        status: 409,
        code: "stale_revision",
        message: "Not saved: someone else changed this draft.",
      },
    });
    renderTeam(
      <SaveCaseForm
        teamId="t-1"
        editor={stopped}
        exchange={{ prompt: "Write the Q3 report", answer: "x", triggered: true }}
        onDone={vi.fn()}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: "Add to evals/cases.yaml" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/someone else changed this draft/);
    expect(stopped.edit).not.toHaveBeenCalled();
  });

  it("refuses an id the suite already has, at the field, focused", async () => {
    stubApi({});
    const ed = fakeEditor({
      files: [
        { path: "SKILL.md" },
        { path: "evals/cases.yaml" },
      ] as unknown as DraftEditor["files"],
      texts: {
        "SKILL.md": SKILL_MD,
        "evals/cases.yaml":
          "cases:\n  - id: write-the-q3-report\n    prompt: x\n    expect: {triggers: true}\n",
      },
    });
    renderTeam(
      <SaveCaseForm
        teamId="t-1"
        editor={ed}
        exchange={{ prompt: "Write the Q3 report", answer: "", triggered: false }}
        onDone={vi.fn()}
      />,
    );
    // The suggested id is free; typing a taken one says so at the field.
    const id = (await screen.findByDisplayValue("write-the-q3-report-2")) as HTMLInputElement;
    await userEvent.clear(id);
    await userEvent.type(id, "write-the-q3-report");
    expect(screen.getByText("That id is already in evals/cases.yaml.")).toBeDefined();
    await userEvent.click(screen.getByRole("button", { name: "Add to evals/cases.yaml" }));
    const error = screen.getByText("That id is already in evals/cases.yaml.");
    await waitFor(() => expect(document.activeElement).toBe(error));
    expect(ed.edit).not.toHaveBeenCalled();
  });
});
