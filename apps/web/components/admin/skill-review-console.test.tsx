// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SiteAccess } from "../../lib/admin/nav/types";
import { must } from "../../lib/testing/must";
import { ConsoleAccessContext } from "./console-context";
import { NOT_READY_NOTICE, SkillReviewQueuePage } from "./site/skill-review-queue";
import { SkillReviewPage } from "./site/skill-review-page";
import { ME, answerConfirm, forbidNativeConfirm, renderSite, stubApi } from "./testing";

/** KOBE-334 (SK22, SK23): the Registry queue and the review screen. */
const BASE = "/v1/site/skills/registry";
const ID = "v-1";

const item = (over: Record<string, unknown> = {}) => ({
  id: ID,
  skill: { id: "s-1", name: "sales-report" },
  semver: "0.2.0",
  previous: { id: "v-0", semver: "0.1.0" },
  bump: "minor",
  changed_files: 2,
  state: "submitted",
  verdict: "pass",
  submitted_by: { id: "u-a", name: "Author" },
  submitted_at: "2026-10-19T10:00:00Z",
  claimed_by: null,
  authoritative_scorecard: false,
  ...over,
});

const detail = (over: Record<string, unknown> = {}) => ({
  id: ID,
  skill: {
    id: "s-1",
    name: "sales-report",
    status: "active",
    maintainers: [{ user_id: "u-a", name: "Author" }],
  },
  semver: "0.2.0",
  state: "submitted",
  previous: { id: "v-0", semver: "0.1.0" },
  bump: "minor",
  verdict: "caution",
  scan: {
    findings: [{ file: "SKILL.md", line: 3, rule: "prerequisite-step" }],
    rules_version: "3",
  },
  findings: [
    {
      key: "prerequisite-step@SKILL.md:3",
      rule: "prerequisite-step",
      file: "SKILL.md",
      line: 3,
      severity: "caution",
      category: "prose",
      acknowledged: null,
    },
  ],
  scorecard: { cases: 5, pass_rate_with: 0.8, lift: 0.2 },
  authoritative_scorecard: null,
  reruns: [],
  manifest: {},
  capabilities: {
    egress: [
      { host: "pypi.org", in_ceiling: true },
      { host: "example.com", in_ceiling: false },
    ],
    packages: {},
  },
  provenance: { from_conversation: true },
  source: { team_name: "Dev", scope: "team" },
  submitted_by: { id: "u-a", name: "Author" },
  confirmed_by: null,
  submitted_at: "2026-10-19T10:00:00Z",
  claimed_by: null,
  self_approved: false,
  similar_names: ["sales-reports"],
  checklist: [
    { id: "instructions_match", label: "The instructions match the description" },
    { id: "no_secrets", label: "No secrets" },
  ],
  events: [
    {
      action: "submitted",
      actor: { id: "u-a", name: "Author" },
      note: null,
      at: "2026-10-19T10:00:00Z",
    },
  ],
  approve_problems: [
    {
      code: "authoritative_scorecard_missing",
      message: "Authoritative scorecard missing: re-run the evals.",
    },
  ],
  ...over,
});

const diff = {
  against: { id: "v-0", semver: "0.1.0" },
  files: [
    {
      path: "SKILL.md",
      status: "changed",
      size: 10,
      binary: false,
      hunks: [
        {
          old_start: 1,
          old_lines: 1,
          new_start: 1,
          new_lines: 1,
          lines: ["-old line", "+new line"],
        },
      ],
    },
    { path: "evals/cases.yaml", status: "unchanged", size: 5, binary: false, hunks: [] },
  ],
  changed_files: 1,
  truncated: false,
};

function renderReviewer(ui: React.ReactElement) {
  const access: SiteAccess = {
    console: "site",
    user: ME,
    siteRole: "user",
    grants: ["skill_reviewer"],
  };
  return render(<ConsoleAccessContext.Provider value={access}>{ui}</ConsoleAccessContext.Provider>);
}

beforeEach(() => forbidNativeConfirm());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the Registry queue", () => {
  it("lists versions with their bump and changed files, and says when the Registry isn't ready", async () => {
    stubApi({
      [`GET ${BASE}?state=open`]: [200, { items: [item()] }],
      [`GET ${BASE}/status`]: [200, { ready: false, registry_team: null }],
    });
    renderReviewer(<SkillReviewQueuePage />);
    const row = (await screen.findByRole("link", { name: "sales-report" })).closest("tr");
    expect(row?.textContent).toContain("0.2.0");
    expect(row?.textContent).toContain("from 0.1.0, minor");
    expect(within(row as HTMLElement).getByText("2")).toBeTruthy();
    expect(await screen.findByText(NOT_READY_NOTICE)).toBeTruthy();
  });
});

describe("the review screen (ac-1, ac-2)", () => {
  it("opens on the diff, then the evidence; Approve stays off with its reasons", async () => {
    stubApi({
      [`GET ${BASE}/${ID}`]: [200, detail()],
      [`GET ${BASE}/${ID}/diff`]: [200, diff],
    });
    renderReviewer(<SkillReviewPage versionId={ID} />);
    const diffHeading = await screen.findByRole("heading", { name: "Diff" });
    const evidence = screen.getByRole("heading", { name: "Evidence" });
    // The diff comes first in the page.
    expect(
      diffHeading.compareDocumentPosition(evidence) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(await screen.findByText("+new line")).toBeTruthy();
    expect(screen.getByText(/Against the approved version 0\.1\.0: 1 changed file/)).toBeTruthy();
    expect(screen.getByText("not in the site egress ceiling")).toBeTruthy();
    expect(screen.getByText(/Close to sales-reports/)).toBeTruthy();
    expect(screen.getByText(/No authoritative scorecard yet/)).toBeTruthy();
    expect(screen.getByText("Authoritative scorecard missing: re-run the evals.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Approve" }).hasAttribute("disabled")).toBe(true);
    // A Skill reviewer never blocks (SK22).
    expect(screen.queryByRole("button", { name: "Reject and block" })).toBeNull();
  });

  it("asks for a note before Request changes and sends the checklist", async () => {
    const calls = stubApi({
      [`GET ${BASE}/${ID}`]: [
        [200, detail()],
        [200, detail({ state: "changes_requested" })],
      ],
      [`GET ${BASE}/${ID}/diff`]: [200, diff],
      [`POST ${BASE}/${ID}/decision`]: [200, { id: ID, state: "changes_requested" }],
    });
    renderReviewer(<SkillReviewPage versionId={ID} />);
    await userEvent.click(await screen.findByRole("button", { name: "Request changes" }));
    expect(await screen.findByText("Write a note for the author first.")).toBeTruthy();
    expect(calls.some((c) => c.method === "POST")).toBe(false);
    await userEvent.type(screen.getByLabelText("Note"), "Explain the script.");
    await userEvent.click(screen.getByLabelText("No secrets"));
    await userEvent.click(screen.getByRole("button", { name: "Request changes" }));
    await waitFor(() => expect(calls.some((c) => c.method === "POST")).toBe(true));
    const post = calls.find((c) => c.method === "POST");
    expect(JSON.parse(String(post?.body))).toEqual({
      action: "request_changes",
      note: "Explain the script.",
      checklist: { instructions_match: false, no_secrets: true },
    });
    expect(await screen.findByText(/Sent back to the author's Workbench/)).toBeTruthy();
  });

  it("lets a Site admin approve, and Reject and block after confirming", async () => {
    const ready = detail({ approve_problems: [], authoritative_scorecard: { cases: 5 } });
    const calls = stubApi({
      [`GET ${BASE}/${ID}`]: [200, ready],
      [`GET ${BASE}/${ID}/diff`]: [200, diff],
      [`POST ${BASE}/${ID}/decision`]: [200, { id: ID, state: "rejected" }],
    });
    renderSite(<SkillReviewPage versionId={ID} />, "admin");
    expect((await screen.findByRole("button", { name: "Approve" })).hasAttribute("disabled")).toBe(
      false,
    );
    await userEvent.click(screen.getByRole("button", { name: "Reject and block" }));
    await answerConfirm(/block its hash everywhere/, "Reject and block");
    await waitFor(() => expect(calls.some((c) => c.method === "POST")).toBe(true));
    const post = calls.find((c) => c.method === "POST");
    expect(JSON.parse(String(post?.body))).toMatchObject({ action: "reject_and_block" });
  });

  it("claims an unclaimed version", async () => {
    const calls = stubApi({
      [`GET ${BASE}/${ID}`]: [
        [200, detail()],
        [200, detail({ state: "in_review", claimed_by: { id: ME.id, name: ME.name } })],
      ],
      [`GET ${BASE}/${ID}/diff`]: [200, diff],
      [`POST ${BASE}/${ID}/claim`]: [200, { id: ID, state: "in_review" }],
    });
    renderReviewer(<SkillReviewPage versionId={ID} />);
    await userEvent.click(await screen.findByRole("button", { name: "Claim" }));
    expect(await screen.findByRole("button", { name: "Let go" })).toBeTruthy();
    expect(calls.filter((c) => c.method === "POST").map((c) => c.url)).toEqual([
      `${BASE}/${ID}/claim`,
    ]);
  });

  it("acknowledges a Caution finding", async () => {
    const calls = stubApi({
      [`GET ${BASE}/${ID}`]: [200, detail()],
      [`GET ${BASE}/${ID}/diff`]: [200, diff],
      [`POST ${BASE}/${ID}/acknowledgements`]: [
        200,
        { finding: "prerequisite-step@SKILL.md:3", acknowledged: true },
      ],
    });
    renderReviewer(<SkillReviewPage versionId={ID} />);
    await userEvent.click(
      await screen.findByRole("button", {
        name: "Acknowledge prerequisite-step in SKILL.md line 3",
      }),
    );
    await waitFor(() =>
      expect(calls.find((c) => c.url.endsWith("/acknowledgements"))?.body).toBe(
        JSON.stringify({ finding: "prerequisite-step@SKILL.md:3" }),
      ),
    );
  });

  it("shows the external scanner's findings apart, advisory, and its state (KOBE-341)", async () => {
    stubApi({
      [`GET ${BASE}/${ID}`]: [
        200,
        detail({
          scan: {
            findings: [],
            external: {
              status: "done",
              scanner: "cisco-ai-skill-scanner",
              version: "2.2.1",
              findings: [],
              truncated: false,
              started_at: null,
              finished_at: "2026-10-19T10:01:00Z",
            },
          },
          findings: [
            {
              key: "cisco:YARA_prompt_injection_generic@SKILL.md:2",
              rule: "cisco:YARA_prompt_injection_generic",
              file: "SKILL.md",
              line: 2,
              severity: "caution",
              category: "prompt_injection",
              acknowledged: null,
              source: "external",
              title: "PROMPT INJECTION detected by YARA",
              external_severity: "critical",
            },
            {
              key: "cisco:MANIFEST_MISSING_LICENSE@SKILL.md:0",
              rule: "cisco:MANIFEST_MISSING_LICENSE",
              file: "SKILL.md",
              line: 0,
              severity: "info",
              category: "policy_violation",
              acknowledged: null,
              source: "external",
              title: "Skill does not specify a license",
              external_severity: "info",
            },
          ],
        }),
      ],
      [`GET ${BASE}/${ID}/diff`]: [200, diff],
    });
    renderReviewer(<SkillReviewPage versionId={ID} />);
    expect(
      await screen.findByText(/External scanner \(advisory\): cisco-ai-skill-scanner 2\.2\.1/),
    ).toBeTruthy();
    expect(screen.getByText(/PROMPT INJECTION detected by YARA/)).toBeTruthy();
    expect(screen.getByText("critical")).toBeTruthy();
    // A Caution one is acknowledged like Kaiju's own; an info one needs nothing.
    expect(
      screen.getByRole("button", {
        name: "Acknowledge cisco:YARA_prompt_injection_generic in SKILL.md line 2",
      }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /MANIFEST_MISSING_LICENSE/ })).toBeNull();
  });

  it("says when the external scan is running or failed", async () => {
    stubApi({
      [`GET ${BASE}/${ID}`]: [
        200,
        detail({
          scan: { findings: [], external: { status: "running", started_at: "x", job: "j" } },
          findings: [],
        }),
      ],
      [`GET ${BASE}/${ID}/diff`]: [200, diff],
    });
    renderReviewer(<SkillReviewPage versionId={ID} />);
    expect(
      await screen.findByText(/External scanner: scanning. Approve waits for its findings./),
    ).toBeTruthy();
  });

  it("makes a scan that did not complete an item to acknowledge (review-341 M2)", async () => {
    stubApi({
      [`GET ${BASE}/${ID}`]: [
        200,
        detail({
          scan: {
            findings: [],
            external: { status: "skipped", reason: "too_large", finished_at: "x" },
          },
          findings: [
            {
              key: "cisco:scan_incomplete@:0",
              rule: "cisco:scan_incomplete",
              file: "",
              line: 0,
              severity: "caution",
              category: null,
              acknowledged: null,
              source: "external",
              title:
                "The external scan did not complete (too_large): judge the package without it.",
              external_severity: "incomplete",
            },
          ],
        }),
      ],
      [`GET ${BASE}/${ID}/diff`]: [200, diff],
    });
    renderReviewer(<SkillReviewPage versionId={ID} />);
    expect(
      await screen.findByText(/External scanner: skipped \(the package is too large/),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Acknowledge cisco:scan_incomplete" })).toBeTruthy();
  });

  it("re-runs the evals in the Registry team and shows the latest run (KOBE-335)", async () => {
    const entry = (over: Record<string, unknown>) => ({
      eval_run_id: "e-0",
      started_by: { id: "u-r", name: "Rae" },
      started_at: "2026-10-19T11:00:00Z",
      status: "completed",
      cancelled_by: null,
      progress: { done: 5, total: 5 },
      pass_rate: 0.4,
      lift: 0,
      current: false,
      lower_than_current: true,
      ...over,
    });
    const running = detail({
      reruns: [
        entry({}),
        entry({
          eval_run_id: "e-1",
          status: "running",
          progress: { done: 1, total: 5 },
          pass_rate: null,
          lower_than_current: false,
        }),
      ],
    });
    const calls = stubApi({
      [`GET ${BASE}/${ID}`]: [
        [200, detail()],
        [200, running],
      ],
      [`GET ${BASE}/${ID}/diff`]: [200, diff],
      [`POST ${BASE}/${ID}/rerun-evals`]: [202, { eval_run_id: "e-1" }],
    });
    renderReviewer(<SkillReviewPage versionId={ID} />);
    await userEvent.click(await screen.findByRole("button", { name: "Re-run evals" }));
    expect(await screen.findByText("scored lower")).toBeTruthy();
    expect(screen.getByText(/running \(1 of 5\)/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Cancel re-run" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Re-run evals" }).hasAttribute("disabled")).toBe(
      true,
    );
    expect(calls.filter((c) => c.method === "POST").map((c) => c.url)).toEqual([
      `${BASE}/${ID}/rerun-evals`,
    ]);
  });

  it("explains up front why Re-run evals is off, with the way to the grant (KOBE-995)", async () => {
    const blocked = detail({
      rerun_blocked: {
        code: "not_registry_member",
        message: "Re-runs run in the Registry team as one of its members, and you aren't one.",
      },
    });
    stubApi({
      [`GET ${BASE}/${ID}`]: [200, blocked],
      [`GET ${BASE}/${ID}/diff`]: [200, diff],
    });
    renderSite(<SkillReviewPage versionId={ID} />, "admin");
    const button = await screen.findByRole("button", { name: "Re-run evals" });
    expect(button.hasAttribute("disabled")).toBe(true);
    expect(screen.getByText(/you aren't one/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Skill reviewers" }).getAttribute("href")).toBe(
      "/admin/site/roles#skill-reviewers",
    );
    // The reason names the button it explains.
    const reason = must(button.getAttribute("aria-describedby"));
    expect(document.getElementById(reason)?.textContent).toMatch(/you aren't one/);
  });

  it("says when the Registry team has no model to re-run on (KOBE-995)", async () => {
    stubApi({
      [`GET ${BASE}/${ID}`]: [
        200,
        detail({
          rerun_blocked: { code: "registry_no_model", message: "No default model there." },
        }),
      ],
      [`GET ${BASE}/${ID}/diff`]: [200, diff],
    });
    renderReviewer(<SkillReviewPage versionId={ID} />);
    expect(await screen.findByText("No default model there.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Re-run evals" }).hasAttribute("disabled")).toBe(
      true,
    );
    // A Skill reviewer can't open Site roles: no link they can't follow.
    expect(screen.queryByRole("link", { name: "Skill reviewers" })).toBeNull();
  });

  it("shows a refused re-run next to its button and moves focus there (KOBE-995)", async () => {
    stubApi({
      [`GET ${BASE}/${ID}`]: [200, detail()],
      [`GET ${BASE}/${ID}/diff`]: [200, diff],
      [`POST ${BASE}/${ID}/rerun-evals`]: [
        409,
        { code: "too_many_evals", message: "The Registry team runs too many evals now." },
      ],
    });
    renderReviewer(<SkillReviewPage versionId={ID} />);
    await userEvent.click(await screen.findByRole("button", { name: "Re-run evals" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/too many evals/);
    const scorecards = screen.getByRole("region", { name: "Scorecards" });
    expect(scorecards.contains(alert)).toBe(true);
    await waitFor(() =>
      expect(must(alert.closest("[tabindex]")).contains(document.activeElement)).toBe(true),
    );
  });

  it("shows refused Claim, Acknowledge and decisions beside their buttons (KOBE-995)", async () => {
    stubApi({
      [`GET ${BASE}/${ID}`]: [200, detail()],
      [`GET ${BASE}/${ID}/diff`]: [200, diff],
      [`POST ${BASE}/${ID}/claim`]: [409, { code: "claimed", message: "Rae claimed it first." }],
      [`POST ${BASE}/${ID}/acknowledgements`]: [
        409,
        { code: "decided", message: "It was decided meanwhile." },
      ],
      [`POST ${BASE}/${ID}/decision`]: [403, { code: "own_submission", message: "Not yours." }],
    });
    renderReviewer(<SkillReviewPage versionId={ID} />);
    await userEvent.click(await screen.findByRole("button", { name: "Claim" }));
    const claimed = await screen.findByText("Rae claimed it first.");
    const claimBar = must(screen.getByRole("button", { name: "Claim" }).parentElement);
    expect(claimBar.parentElement?.contains(claimed)).toBe(true);
    await waitFor(() =>
      expect(must(claimed.closest("[tabindex]")).contains(document.activeElement)).toBe(true),
    );

    const ack = screen.getByRole("button", {
      name: "Acknowledge prerequisite-step in SKILL.md line 3",
    });
    await userEvent.click(ack);
    const ackError = await screen.findByText("It was decided meanwhile.");
    expect(must(ack.closest("li")).contains(ackError)).toBe(true);
    // One refusal at a time: the Claim one is gone.
    expect(screen.queryByText("Rae claimed it first.")).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Reject" }));
    const decided = await screen.findByText("Not yours.");
    expect(screen.getByRole("region", { name: "Decision" }).contains(decided)).toBe(true);
    await waitFor(() =>
      expect(must(decided.closest("[tabindex]")).contains(document.activeElement)).toBe(true),
    );
  });

  it("loads a skipped file's diff and shows a too-large file whole (review-335 M2)", async () => {
    const skippedDiff = {
      ...diff,
      truncated: true,
      files: [
        {
          path: "SKILL.md",
          status: "changed",
          size: 10,
          binary: false,
          not_diffed: "skipped",
          hunks: [],
        },
        {
          path: "data.csv",
          status: "changed",
          size: 9,
          binary: false,
          not_diffed: "too_large",
          hunks: [],
        },
      ],
    };
    const calls = stubApi({
      [`GET ${BASE}/${ID}`]: [200, detail()],
      [`GET ${BASE}/${ID}/diff`]: [200, skippedDiff],
      [`GET ${BASE}/${ID}/diff?path=SKILL.md`]: [
        200,
        {
          path: "SKILL.md",
          status: "changed",
          size: 10,
          binary: false,
          hunks: [
            { old_start: 1, old_lines: 1, new_start: 1, new_lines: 1, lines: ["+loaded line"] },
          ],
        },
      ],
      [`GET ${BASE}/${ID}/file?path=data.csv`]: [
        200,
        {
          path: "data.csv",
          size: 9,
          sha256: "ab".repeat(32),
          encoding: "text",
          text: "a,b\u202E\n",
          truncated: false,
        },
      ],
    });
    renderReviewer(<SkillReviewPage versionId={ID} />);
    await userEvent.click(await screen.findByRole("button", { name: "Load diff of SKILL.md" }));
    expect(await screen.findByText("+loaded line")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "View data.csv" }));
    expect(await screen.findByText("⟨U+202E⟩")).toBeTruthy();
    expect(screen.getByText("ab".repeat(32))).toBeTruthy();
    expect(calls.map((c) => c.url)).toContain(`${BASE}/${ID}/file?path=data.csv`);
  });

  it("reads a script with a bad byte whole, escaped, and flags it (review-336 M1)", async () => {
    const calls = stubApi({
      [`GET ${BASE}/${ID}`]: [200, detail()],
      [`GET ${BASE}/${ID}/diff`]: [
        200,
        {
          ...diff,
          files: [{ path: "scripts/run.sh", status: "changed", size: 9, binary: true, hunks: [] }],
        },
      ],
      [`GET ${BASE}/${ID}/file?path=scripts%2Frun.sh`]: [
        200,
        {
          path: "scripts/run.sh",
          size: 9,
          sha256: "cd".repeat(32),
          encoding: "hex",
          text: "00000000  00 41",
          truncated: true,
        },
      ],
    });
    renderReviewer(<SkillReviewPage versionId={ID} />);
    expect(await screen.findByText(/code that isn.t plain text/)).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "View scripts/run.sh" }));
    expect(await screen.findByText(/Hex dump/)).toBeTruthy();
    expect(screen.getByText(/Only the beginning of scripts\/run.sh is shown/)).toBeTruthy();
    expect(calls.map((c) => c.url)).toContain(`${BASE}/${ID}/file?path=scripts%2Frun.sh`);
  });
});
