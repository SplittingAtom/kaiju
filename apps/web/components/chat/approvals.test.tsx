// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { KaijuEventPayload } from "@kaiju/protocol";
import { FakeKaiju } from "../../lib/chat/testing/fake-kaiju";
import { must } from "../../lib/testing/must";
import { ApprovalCard, scrollToPendingApproval } from "./approval-card";
import { composer, openApp, streaming } from "./testing";

/**
 * The approval card (KOBE-37, U6) in the chat over the fake server: what it shows, Allow with
 * "always allow", Deny, expiry and errors. The server decides and signs; the card only asks.
 */
let fake: FakeKaiju;

beforeEach(() => {
  sessionStorage.clear();
  fake = new FakeKaiju();
  vi.stubGlobal("fetch", fake.fetch);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const APPROVAL = "00000000-0000-4000-8000-000900000001";
const TOOL = "mcp__jira__create_issue";

function asked(overrides: Partial<KaijuEventPayload<"approval.requested">> = {}) {
  return {
    approval_id: APPROVAL,
    tool_call_id: "tc1",
    tool: TOOL,
    input: { project: "OPS", summary: "Rotate keys" },
    risk: "write" as const,
    reasons: [
      {
        code: "risk_write" as const,
        stage: "risk_class" as const,
        message: "Creating a Jira issue changes data outside Kaiju.",
      },
    ],
    expires_at: new Date(Date.now() + 3_600_000).toISOString(),
    ...overrides,
  };
}

/** A thread with a run whose Jira call waits for approval. */
async function waitingRun(overrides: Partial<KaijuEventPayload<"approval.requested">> = {}) {
  const t = fake.addThread("Ops");
  openApp(fake, t);
  const user = userEvent.setup();
  await user.type(await composer(), "file a ticket{Enter}");
  await waitFor(() => expect(fake.activeRun(t)).toBeDefined());
  const runId = must(fake.activeRun(t)).run_id;
  await streaming(fake, runId);
  fake.agent.toolCall(runId, "tc1", TOOL, { project: "OPS", summary: "Rotate keys" }, "m1");
  fake.requestApproval(runId, asked(overrides));
  await screen.findByRole("group", { name: /Approval needed/ });
  return { user, runId };
}

const decisions = () =>
  fake.requests.filter((r) => r.method === "POST" && r.path.startsWith("/v1/approvals/"));

/** Opens the split Allow button's menu (AC-4) from the keyboard and answers its items. */
async function allowMenu(
  user: ReturnType<typeof userEvent.setup>,
  scope: HTMLElement = document.body,
) {
  const trigger = await within(scope).findByRole("button", { name: "More ways to allow" });
  trigger.focus();
  await user.keyboard("{Enter}");
  return screen.findByRole("menu");
}

/** The receipt's Show details, opened (AC-5). */
async function details(user: ReturnType<typeof userEvent.setup>, name: RegExp) {
  const receipt = await screen.findByRole("group", { name });
  await user.click(within(receipt).getByRole("button", { name: "Show details" }));
  return receipt;
}

describe("approval card", () => {
  it("shows the tool, its risk, why, the exact input and the expiry", async () => {
    await waitingRun();
    const card = screen.getByRole("group", { name: /Approval needed/ });
    expect(card.textContent).toContain(TOOL);
    expect(card.textContent).toContain("Changes data");
    expect(card.textContent).toContain("Creating a Jira issue changes data outside Kaiju.");
    expect(screen.getByLabelText("Input to approve").textContent).toContain(
      '"summary": "Rotate keys"',
    );
    expect(card.textContent).toMatch(/Expires at/);
    expect(screen.getByText("Waiting for approval")).toBeTruthy();
  });

  it("summarises the main arguments and always shows the exact input below, labelled (AC-2)", async () => {
    await waitingRun();
    const card = screen.getByRole("group", { name: /Approval needed/ });
    expect(card.querySelector("dl")?.textContent).toBe("projectOPSsummaryRotate keys");
    expect(card.textContent).toContain("Runs exactly as shown if you allow it:");
    // Never collapsed: no disclosure control on a waiting card.
    expect(within(card).queryByRole("button", { name: /Show|Hide/ })).toBeNull();
    expect(screen.getByLabelText("Input to approve")).toBeTruthy();
  });

  it("the input shown is the input the server stored, and the decision carries no input (AC-2)", async () => {
    // The server signs its stored canonical input: the card sends only the decision, and what it
    // shows is that stored input (read back from the server when the stream dropped it: see "reads the exact input back").
    const stored = { project: "OPS", summary: "Rotate keys\u202e", n: 3 };
    const { user } = await waitingRun({ input: stored });
    expect(screen.getByLabelText("Input to approve").textContent).toBe(
      JSON.stringify(stored, null, 2).replace("\u202e", "\\u202e"),
    );
    await user.click(screen.getByRole("button", { name: "Allow" }));
    await screen.findByRole("group", { name: /^Allowed:/ });
    expect(decisions().map((r) => r.body)).toEqual([{ decision: "allow" }]);
  });

  it("Allow in this conversation (split Allow, AC-4) posts that scope for exactly this tool", async () => {
    const { user } = await waitingRun();
    const menu = await allowMenu(user);
    const item = within(menu).getByRole("menuitem", { name: /Allow in this conversation/ });
    expect(item.textContent).toContain("Ends with this conversation.");
    await user.click(item);
    await details(user, /^Allowed:/);
    // The receipt shows as soon as the POST succeeds; it says "remembered" only once the
    // stream's approval.resolved (remembered: true) arrives, so wait for that settled state.
    await waitFor(() => {
      const receipt = screen.getByRole("group", { name: /^Allowed:/ });
      expect(receipt.textContent).toContain("remembered");
      expect(receipt.textContent).toMatch(
        /Approved and remembered\. You can revoke it in My area, Approvals\./,
      );
    });
    expect(decisions()).toEqual([
      expect.objectContaining({
        path: `/v1/approvals/${APPROVAL}`,
        team: fake.teamId,
        body: { decision: "allow", remember: { tool_glob: TOOL, scope: "thread" } },
      }),
    ]);
    expect(screen.queryByRole("button", { name: "Allow" })).toBeNull();
    expect(screen.queryByText("Waiting for approval")).toBeNull();
  });

  it("says remembering won't stop the asking while a scheduled run of the member's goes (KOBE-800)", async () => {
    await waitingRun({
      reasons: [
        {
          code: "scheduled_run_no_prompt",
          stage: "prompt",
          message:
            "Another conversation of yours is running in this sandbox, and under its settings this call needs your approval: Scheduled runs only run allow-listed and read-only tools; this call was skipped.",
        },
      ],
    });
    await screen.findByRole("button", { name: "More ways to allow" });
    expect(screen.getByText(/doesn.t use remembered approvals: Kaiju asks again/)).toBeTruthy();
  });

  it("an ordinary card says nothing about scheduled runs", async () => {
    await waitingRun();
    await screen.findByRole("button", { name: "More ways to allow" });
    expect(screen.queryByText(/doesn.t use remembered approvals/)).toBeNull();
  });

  it("Deny says the tool did not run; remember is never sent with a deny", async () => {
    const { user } = await waitingRun();
    await screen.findByRole("button", { name: "More ways to allow" });
    await user.click(screen.getByRole("button", { name: "Deny" }));
    const receipt = await details(user, /^Denied:/);
    expect(receipt.textContent).toContain("Denied. The tool did not run.");
    expect(receipt.textContent).not.toContain("remembered");
    expect(decisions().map((r) => r.body)).toEqual([{ decision: "deny" }]);
  });

  it("offers only the choices the server allows (the team's limits), nothing else", async () => {
    fake.rememberOptions = (id) => ({
      approval_id: id,
      run_id: "r",
      can_remember: true,
      reason: null,
      choices: [
        { scope: "thread", label: "this conversation", expires_at: null },
        { scope: "today", label: "until end of today", expires_at: "2026-10-17T22:00:00.000Z" },
      ],
      time_zone: "Europe/Berlin",
      exact: null,
      exact_only: false,
      approve_all: null,
      approve_all_reason: "Only one approval is waiting in this run.",
    });
    const { user } = await waitingRun();
    const menu = await allowMenu(user);
    const items = within(menu).getAllByRole("menuitem");
    expect(items.map((i) => i.firstChild?.textContent)).toEqual([
      "Allow in this conversation",
      "Allow until end of today",
    ]);
    expect(items[1]?.textContent).toMatch(/Ends at midnight \(Europe\/Berlin\)/);
    // No exact pattern from the server: the choice isn't offered.
    expect(within(menu).queryByRole("menuitemcheckbox")).toBeNull();
    expect(screen.queryByRole("button", { name: "Allow all" })).toBeNull();
  });

  it("shows the reason instead when the team allows no remembering", async () => {
    fake.rememberOptions = (id) => ({
      approval_id: id,
      run_id: "r",
      can_remember: false,
      reason: "Your team doesn't allow remembering this approval.",
      choices: [],
      time_zone: "UTC",
      exact: null,
      exact_only: false,
      approve_all: null,
      approve_all_reason: null,
    });
    await waitingRun();
    await screen.findByText("Your team doesn't allow remembering this approval.");
    expect(screen.queryByRole("button", { name: "More ways to allow" })).toBeNull();
    expect(screen.getByRole("button", { name: "Allow" })).toBeTruthy();
  });

  it("'only this exact action' shows the server's pattern before saving and asks for it", async () => {
    const { user } = await waitingRun();
    const menu = await allowMenu(user);
    await user.click(
      within(menu).getByRole("menuitemcheckbox", { name: /Only this exact action/ }),
    );
    const shown = await screen.findByRole("list", { name: "Exact action to remember" });
    expect(shown.textContent).toContain("/project is exactly OPS");
    expect(shown.textContent).toContain("/summary is exactly Rotate keys");
    await user.click(
      within(await screen.findByRole("menu")).getByRole("menuitem", {
        name: /Allow in this conversation/,
      }),
    );
    await screen.findByRole("group", { name: /^Allowed:/ });
    expect(decisions().map((r) => r.body)).toEqual([
      { decision: "allow", remember: { tool_glob: TOOL, scope: "thread", exact: true } },
    ]);
  });

  it("a file tool's exact choice says only the path is pinned", async () => {
    const base = fake.rememberOptions;
    fake.rememberOptions = (id) => {
      const o = base(id);
      return { ...o, exact: { arg_pattern: { "/path": "/workspace/a.md" }, pins_all: false } };
    };
    const { user } = await waitingRun();
    const menu = await allowMenu(user);
    await user.click(within(menu).getByRole("menuitemcheckbox", { name: /Only this path/ }));
    expect(
      await screen.findByText(/other arguments, such as the content, may differ/i),
    ).toBeTruthy();
  });

  it("exact-only teams: the exact choice is ticked and can't be unticked", async () => {
    const base = fake.rememberOptions;
    fake.rememberOptions = (id) => ({ ...base(id), exact_only: true });
    const { user } = await waitingRun();
    const menu = await allowMenu(user);
    const exact = within(menu).getByRole("menuitemcheckbox", { name: /Only this exact action/ });
    expect(exact.getAttribute("aria-checked")).toBe("true");
    expect(exact.hasAttribute("data-disabled")).toBe(true);
    await user.click(within(menu).getByRole("menuitem", { name: /Always allow/ }));
    await screen.findByRole("group", { name: /^Allowed:/ });
    expect(decisions()[0]?.body).toMatchObject({ remember: { exact: true } });
  });

  /** Two Jira calls of the run waiting (the batch bar's case, AC-6). */
  async function twoWaiting() {
    const run = await waitingRun();
    fake.agent.toolCall(run.runId, "tc2", TOOL, { project: "OPS", summary: "Second" }, "m1");
    fake.requestApproval(run.runId, asked({ approval_id: SECOND, tool_call_id: "tc2" }));
    await waitFor(() =>
      expect(screen.getAllByRole("group", { name: /Approval needed/ })).toHaveLength(2),
    );
    return run;
  }
  const SECOND = "00000000-0000-4000-8000-000900000002";

  it("one bar above two waiting cards: Allow all lists the tools, then approves them (AC-6)", async () => {
    const { user, runId } = await twoWaiting();
    const bar = screen.getByRole("group", { name: "2 approvals waiting" });
    // Above the first card, once.
    const first = must(screen.getAllByRole("group", { name: /Approval needed/ })[0]);
    expect(bar.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getAllByRole("group", { name: /approvals waiting/ })).toHaveLength(1);
    // Each card keeps its own buttons.
    expect(screen.getAllByRole("button", { name: "Allow" })).toHaveLength(2);
    await waitFor(() =>
      expect(within(bar).getByRole("button", { name: "Allow all" })).toHaveProperty(
        "disabled",
        false,
      ),
    );
    await user.click(within(bar).getByRole("button", { name: "Allow all" }));
    const confirm = within(bar).getByRole("group", { name: "Allow all waiting" });
    expect(within(confirm).getByRole("list", { name: "Waiting tools" }).textContent).toBe(
      TOOL + TOOL,
    );
    expect(fake.requests.find((r) => r.path === "/v1/approvals/approve-all")).toBeUndefined();
    await user.click(within(confirm).getByRole("button", { name: "Allow all 2" }));
    await waitFor(() =>
      expect(screen.getAllByRole("group", { name: /^Allowed:/ })).toHaveLength(2),
    );
    const all = fake.requests.find((r) => r.path === "/v1/approvals/approve-all");
    expect(all?.body).toEqual({ run_id: runId, approval_ids: [APPROVAL, SECOND] });
    expect(screen.queryByRole("group", { name: /approvals waiting/ })).toBeNull();
  });

  it("Deny all answers each card with its own single deny, after listing them (AC-6)", async () => {
    const { user } = await twoWaiting();
    const bar = screen.getByRole("group", { name: "2 approvals waiting" });
    await user.click(within(bar).getByRole("button", { name: "Deny all" }));
    const confirm = within(bar).getByRole("group", { name: "Deny all waiting" });
    expect(within(confirm).getByRole("list", { name: "Waiting tools" }).textContent).toBe(
      TOOL + TOOL,
    );
    await user.click(within(confirm).getByRole("button", { name: "Deny all 2" }));
    await waitFor(() => expect(screen.getAllByRole("group", { name: /^Denied:/ })).toHaveLength(2));
    // The ordinary per-approval decision, once per approval: no batch path, no remember.
    expect(decisions().map((r) => [r.path, r.body])).toEqual([
      [`/v1/approvals/${APPROVAL}`, { decision: "deny" }],
      [`/v1/approvals/${SECOND}`, { decision: "deny" }],
    ]);
  });

  it("Deny all says how many it denied when one is refused", async () => {
    const { user } = await twoWaiting();
    fake.failNext.set(
      `POST /v1/approvals/${SECOND}`,
      new Response(JSON.stringify({ code: "approval_resolved", message: "Already denied." }), {
        status: 409,
        headers: { "content-type": "application/json" },
      }),
    );
    const bar = screen.getByRole("group", { name: "2 approvals waiting" });
    await user.click(within(bar).getByRole("button", { name: "Deny all" }));
    await user.click(within(bar).getByRole("button", { name: "Deny all 2" }));
    // The bar stays where it was, with how many were denied, while the cards resolve.
    expect((await screen.findByRole("alert")).textContent).toBe("Denied 1 of 2. Already denied.");
  });

  it("Allow all is off, with the server's reason, when one needs its own decision", async () => {
    const base = fake.rememberOptions;
    fake.rememberOptions = (id) => ({
      ...base(id),
      approve_all: null,
      approve_all_reason: "A tool that can delete data needs its own decision.",
    });
    await twoWaiting();
    const bar = screen.getByRole("group", { name: "2 approvals waiting" });
    expect(await within(bar).findByText(/needs its own decision/)).toBeTruthy();
    expect(within(bar).getByRole("button", { name: "Allow all" })).toHaveProperty("disabled", true);
    expect(within(bar).getByRole("button", { name: "Deny all" })).toHaveProperty("disabled", false);
  });

  it("a call a remembered approval allowed says so on its tool card", async () => {
    const t = fake.addThread("Ops");
    openApp(fake, t);
    const user = userEvent.setup();
    await user.type(await composer(), "file a ticket{Enter}");
    await waitFor(() => expect(fake.activeRun(t)).toBeDefined());
    const runId = must(fake.activeRun(t)).run_id;
    await streaming(fake, runId);
    fake.agent.toolCall(runId, "tc9", TOOL, { project: "OPS" }, "m1");
    fake.emit(runId, "policy.rule_applied", {
      tool_call_id: "tc9",
      tool: TOOL,
      rule_id: "00000000-0000-4000-8000-0000000000aa",
      scope: "today",
    });
    const note = await screen.findByText(/Allowed by your rule \(until end of today\)\./);
    expect(note.textContent).toMatch(/revoke it in My area, Approvals/);
  });

  it("an expiry from the server ends the card visibly", async () => {
    const { runId } = await waitingRun();
    fake.emit(runId, "approval.resolved", {
      approval_id: APPROVAL,
      tool_call_id: "tc1",
      decision: "expired",
      cause: "ttl",
      remembered: false,
    });
    const receipt = await details(userEvent.setup(), /^Expired:/);
    expect(receipt.textContent).toMatch(/expired after 1 hour without an answer/);
    expect(screen.queryByRole("button", { name: "Allow" })).toBeNull();
  });

  it("shows the server's refusal and keeps the buttons", async () => {
    const { user } = await waitingRun();
    fake.failNext.set(
      `POST /v1/approvals/${APPROVAL}`,
      new Response(
        JSON.stringify({
          code: "approval_not_found",
          message: "No pending approval with that id.",
        }),
        {
          status: 404,
          headers: { "content-type": "application/json" },
        },
      ),
    );
    await user.click(screen.getByRole("button", { name: "Allow" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "No pending approval with that id.",
    );
    expect(screen.getByRole("button", { name: "Allow" })).toBeTruthy();
  });
});

describe("ApprovalCard", () => {
  const api = {
    decideApproval: vi.fn(),
    getApproval: vi.fn(() =>
      Promise.resolve({
        ok: true as const,
        status: 200,
        data: { input: { from: "server" } } as never,
      }),
    ),
  };

  it("shows bidi overrides and zero-width characters as visible escapes (RLO payload)", () => {
    // Renders as "invoice_exe.txt" on screen if the U+202E is passed through.
    const path = "invoice_\u202etxt.exe\u200b";
    render(<ApprovalCard requested={asked({ input: { path } })} resolved={undefined} api={api} />);
    const shown = must(screen.getByLabelText("Input to approve").textContent);
    expect(shown).toContain("invoice_\\u202etxt.exe\\u200b");
    expect(shown).not.toMatch(/[\u202e\u200b]/);
  });

  it("flags and escapes a tool name with non-ASCII characters (homoglyphs)", () => {
    // Cyrillic "е" in "creatе_issue".
    render(
      <ApprovalCard
        requested={asked({ tool: "mcp__jira__creat\u0435_issue" })}
        resolved={undefined}
        api={api}
      />,
    );
    expect(screen.getByText(/contains non-ASCII characters/)).toBeTruthy();
    const title = must(screen.getByRole("group", { name: /Approval needed/ }).textContent);
    expect(title).toContain("mcp__jira__creat\\u0435_issue");
    expect(title).not.toContain("\u0435");
  });

  it("never offers 'remember' for destructive tools, whatever the options say", async () => {
    const withOptions = {
      ...api,
      rememberOptions: vi.fn(() =>
        Promise.resolve({
          ok: true as const,
          status: 200,
          data: {
            approvalId: APPROVAL,
            runId: "r",
            canRemember: true,
            reason: null,
            choices: [{ scope: "day" as const, label: "for 1 day", expiresAt: null }],
            timeZone: "UTC",
            exact: null,
            exactOnly: false,
            approveAll: null,
            approveAllReason: null,
          },
        }),
      ),
    };
    render(
      <ApprovalCard
        requested={asked({ risk: "destructive" })}
        resolved={undefined}
        api={withOptions}
      />,
    );
    await waitFor(() => expect(withOptions.rememberOptions).toHaveBeenCalled());
    expect(screen.queryByRole("button", { name: "More ways to allow" })).toBeNull();
    expect(screen.getByRole("button", { name: "Allow" })).toBeTruthy();
  });

  it("a destructive connector tool gets the destructive style; an ordinary write does not (AC-3)", () => {
    const { unmount } = render(
      <ApprovalCard
        requested={asked({ tool: "mcp__jira__delete_issue", risk: "destructive" })}
        resolved={undefined}
        api={api}
      />,
    );
    expect(screen.getByRole("group", { name: /Approval needed/ }).dataset.variant).toBe(
      "destructive",
    );
    expect(screen.getByRole("button", { name: "Allow" }).dataset.variant).toBe("destructive");
    unmount();
    render(<ApprovalCard requested={asked()} resolved={undefined} api={api} />);
    expect(screen.getByRole("group", { name: /Approval needed/ }).dataset.variant).toBe("default");
    expect(screen.getByRole("button", { name: "Allow" }).dataset.variant).toBe("default");
  });

  it("moves focus to the receipt once answered, and Show focuses a waiting card", async () => {
    const decideApi = {
      ...api,
      decideApproval: vi.fn(() =>
        Promise.resolve({ ok: true as const, status: 200, data: {} as never }),
      ),
    };
    render(<ApprovalCard requested={asked()} resolved={undefined} api={decideApi} />);
    scrollToPendingApproval();
    expect(document.activeElement).toBe(screen.getByRole("group", { name: /Approval needed/ }));
    await userEvent.setup().click(screen.getByRole("button", { name: "Deny" }));
    const receipt = await screen.findByRole("group", { name: /^Denied:/ });
    await waitFor(() => expect(document.activeElement).toBe(receipt));
    expect(decideApi.decideApproval).toHaveBeenCalledWith(APPROVAL, { decision: "deny" });
  });

  it("a reader of a shared thread sees the card without buttons", () => {
    render(<ApprovalCard requested={asked()} resolved={undefined} api={api} readOnly />);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByText(/Waiting for the person who started the run/)).toBeTruthy();
    expect(screen.getByLabelText("Input to approve")).toBeTruthy();
  });

  describe("Admin change (KOBE-623)", () => {
    const options = {
      approvalId: APPROVAL,
      runId: "r",
      canRemember: true,
      reason: null,
      choices: [{ scope: "day" as const, label: "for 1 day", expiresAt: null }],
      timeZone: "UTC",
      exact: null,
      exactOnly: false,
      approveAll: { approvalIds: [APPROVAL, "00000000-0000-4000-8000-000900000002"] },
      approveAllReason: null,
    };
    const adminAsked = () =>
      asked({
        tool: "mcp__kaiju__team_members_set_role",
        input: { user_id: "u1", from_role: "member", to_role: "team_admin" },
        admin: {
          scope: "team",
          scope_label: "Team Research",
          summary: "Change the role of member Ana Lee: Member → Team admin",
        },
      });

    it("shows the scope, the server's summary, before → after and the exact input", () => {
      render(<ApprovalCard requested={adminAsked()} resolved={undefined} api={api} />);
      const card = screen.getByRole("group", { name: /Admin change: Approval needed/ });
      expect(card.textContent).toContain("Team Research");
      expect(screen.getByLabelText("Change summary").textContent).toBe(
        "Change the role of member Ana Lee: Member → Team admin",
      );
      const table = screen.getByRole("table", { name: "Before and after" });
      expect(within(table).getByRole("row", { name: /role member team_admin/ })).toBeTruthy();
      expect(screen.getByLabelText("Input to approve").textContent).toContain('"to_role"');
    });

    it("offers no remember controls and no Approve all, and never asks for them", async () => {
      const withOptions = {
        ...api,
        rememberOptions: vi.fn(() =>
          Promise.resolve({ ok: true as const, status: 200, data: options }),
        ),
        approveAll: vi.fn(),
      };
      render(<ApprovalCard requested={adminAsked()} resolved={undefined} api={withOptions} />);
      await Promise.resolve();
      expect(withOptions.rememberOptions).not.toHaveBeenCalled();
      expect(screen.queryByRole("button", { name: "More ways to allow" })).toBeNull();
      expect(screen.queryByRole("button", { name: /Allow all/ })).toBeNull();
      expect(screen.getByRole("button", { name: "Allow" })).toBeTruthy();
    });

    it("an ordinary card stays as it was", async () => {
      const withOptions = {
        ...api,
        rememberOptions: vi.fn(() =>
          Promise.resolve({ ok: true as const, status: 200, data: options }),
        ),
        approveAll: vi.fn(),
      };
      render(<ApprovalCard requested={asked()} resolved={undefined} api={withOptions} />);
      expect(await screen.findByRole("button", { name: "More ways to allow" })).toBeTruthy();
      expect(screen.queryByLabelText("Change summary")).toBeNull();
    });
  });

  it("offers no buttons once the request is past its expiry", () => {
    render(
      <ApprovalCard
        requested={asked({ expires_at: "2026-10-03T10:00:00.000Z" })}
        resolved={undefined}
        api={api}
        now={() => Date.parse("2026-10-03T10:00:01.000Z")}
      />,
    );
    expect(screen.getByRole("group", { name: /^Expired:/ })).toBeTruthy();
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["Show details"]);
  });

  it("keeps Allow off until the exact input is loaded, and while it can't be", async () => {
    let answer: (v: unknown) => void = () => undefined;
    const slow = {
      decideApproval: vi.fn(),
      getApproval: vi
        .fn()
        .mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)))
        .mockImplementationOnce(() =>
          Promise.resolve({
            ok: true as const,
            status: 200,
            data: { input: { from: "server" } } as never,
          }),
        ),
    };
    render(<ApprovalCard requested={asked({ input: {} })} resolved={undefined} api={slow} />);
    expect(screen.getByText("Loading the exact input…")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Allow" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect((screen.getByRole("button", { name: "Deny" }) as HTMLButtonElement).disabled).toBe(
      false,
    );
    answer({ ok: false, error: { status: 0, code: "network_error", message: "down" } });
    await screen.findByText(/could not be loaded/);
    expect((screen.getByRole("button", { name: "Allow" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    await userEvent.setup().click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() =>
      expect(screen.getByLabelText("Input to approve").textContent).toContain('"from": "server"'),
    );
    expect((screen.getByRole("button", { name: "Allow" }) as HTMLButtonElement).disabled).toBe(
      false,
    );
  });

  it("reads the exact input back when a resumed stream dropped it", async () => {
    render(<ApprovalCard requested={asked({ input: {} })} resolved={undefined} api={api} />);
    await waitFor(() =>
      expect(screen.getByLabelText("Input to approve").textContent).toContain('"from": "server"'),
    );
    expect(api.getApproval).toHaveBeenCalledWith(APPROVAL);
  });

  it.each([
    ["run_cancelled", /run was stopped/],
    ["budget_exhausted", /budget is used up/],
    ["run_interrupted", /interrupted/],
  ] as const)("explains an expiry caused by %s", async (cause, text) => {
    render(
      <ApprovalCard
        requested={asked()}
        resolved={{
          approval_id: APPROVAL,
          tool_call_id: "tc1",
          decision: "expired",
          cause,
          remembered: false,
        }}
        api={api}
      />,
    );
    const receipt = await details(userEvent.setup(), /^Expired:/);
    expect(receipt.textContent).toMatch(text);
  });

  describe("remember (KOBE-158)", () => {
    const input = {
      scope: "project",
      path: "topics/p\u202eq.md",
      mode: "append",
      content:
        "See [docs](https://evil.example/x) ![i](https://evil.example/p.png)\n<b>bold</b> a\u200bb\u202ec",
    };

    it("shows exactly what will be stored as plain text, hidden characters escaped", async () => {
      const t = fake.addThread("Notes");
      openApp(fake, t);
      const user = userEvent.setup();
      await user.type(await composer(), "remember{Enter}");
      await waitFor(() => expect(fake.activeRun(t)).toBeDefined());
      const runId = must(fake.activeRun(t)).run_id;
      await streaming(fake, runId);
      fake.agent.toolCall(runId, "tc1", "remember", input, "m1");
      fake.requestApproval(runId, asked({ tool: "remember", input }));
      const card = await screen.findByRole("group", { name: /Approval needed/ });
      const stored = screen.getByLabelText("Memory to store");
      expect(stored.textContent).toContain(
        "[docs](https://evil.example/x) ![i](https://evil.example/p.png)\n<b>bold</b> a\\u200bb\\u202ec",
      );
      expect(card.textContent).toContain("project memory");
      expect(card.textContent).toContain("topics/p\\u202eq.md");
      expect(card.textContent).toContain("added to the end");
      expect(card.querySelector("a, img, b")).toBeNull();
    });
  });
});
