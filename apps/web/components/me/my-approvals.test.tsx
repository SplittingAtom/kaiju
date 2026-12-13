// @vitest-environment happy-dom
import { cleanup, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { must } from "../../lib/testing/must";
import { answerConfirm, forbidNativeConfirm, renderTeam, stubApi, TEAM } from "../admin/testing";
import { MyApprovalsPage } from "./my-approvals-page";

const MEMBER = { role: "member", permissions: ["team.chat"] } as const;
const THREAD = "00000000-0000-4000-8000-00000000d001";
const LIST = "GET /v1/me/approvals/remembered";
const OPS = { id: "t-ops", name: "Ops" };
const ALPHA = { id: "t-alpha", name: "Alpha" };

const rule = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  user_id: "u-me",
  user_name: "Me",
  tool_glob: "share_file",
  arg_pattern: null,
  remember_scope: "forever",
  thread_id: null,
  thread_title: null,
  run_id: null,
  created_at: "2026-10-16T10:00:00Z",
  expires_at: null,
  last_used_at: null,
  masked: false,
  applies: true,
  ended_reason: null,
  team_id: TEAM.id,
  team_name: TEAM.name,
  ...over,
  arg_pointers: Object.keys((over.arg_pattern as Record<string, string> | null) ?? {}),
});

const inTeam = (t: { id: string; name: string }) => ({ team_id: t.id, team_name: t.name });
const STALE = "This tool can delete data, so approvals of it are never remembered.";

const routes = {
  [LIST]: [
    200,
    {
      rules: [
        rule("r-ops", { ...inTeam(OPS), tool_glob: "read" }),
        rule("r-1", {
          tool_glob: "write",
          remember_scope: "thread",
          thread_id: THREAD,
          thread_title: "Q3 <b>report</b>",
          last_used_at: "2026-10-17T09:00:00Z",
        }),
        rule("r-2", {
          tool_glob: "edit",
          remember_scope: "today",
          arg_pattern: { "/path": "/workspace/q3\\*.md" },
          expires_at: "2026-10-17T22:00:00Z",
        }),
        rule("r-alpha", { ...inTeam(ALPHA), tool_glob: "web_fetch" }),
        rule("r-stale", { ...inTeam(OPS), tool_glob: "bash", applies: false, ended_reason: STALE }),
      ],
    },
  ],
  "GET /v1/me/time-zone": [200, { time_zone: "Europe/Berlin" }],
} as const;

const table = () => screen.findByRole("table", { name: /Your remembered approvals/ });
/** Each row's text, group header rows included, in order. */
const rowTexts = async () =>
  within(await table())
    .getAllByRole("row")
    .slice(1)
    .map((r) => r.textContent ?? "");

beforeEach(forbidNativeConfirm);
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("My Approvals across Workspaces (KOBE-1005)", () => {
  it("groups by Workspace, the current one first then A-Z, by tool within, with a Workspace column", async () => {
    stubApi(routes);
    const { container } = renderTeam(<MyApprovalsPage />, MEMBER);
    expect(await table()).toBeTruthy();
    const headers = within(await table())
      .getAllByRole("columnheader")
      .map((h) => h.textContent);
    expect(headers[0]).toBe("Workspace");
    const rows = await rowTexts();
    expect(rows.map((r) => r.slice(0, 40))).toEqual([
      expect.stringMatching(/^Finance \(current Workspace\)/),
      expect.stringMatching(/^Financeedit/),
      expect.stringMatching(/^Financewrite/),
      expect.stringMatching(/^Alpha/),
      expect.stringMatching(/^Alphaweb_fetch/),
      expect.stringMatching(/^Ops/),
      expect.stringMatching(/^Opsread/),
    ]);
    expect(screen.getByText(/across your Workspaces/)).toBeTruthy();
    // Details as before: thread link (text, never markup), the exact pattern as literal text.
    expect(container.querySelector("b")).toBeNull();
    const link = screen.getByRole("link", { name: "Q3 <b>report</b>" });
    expect(link.getAttribute("href")).toBe(`/?thread=${THREAD}`);
    expect(rows[1]).toMatch(/until end of today.*\/path is exactly \/workspace\/q3\*\.md/);
    expect(rows[2]).toMatch(/With the conversation/);
  });

  it("filters to one Workspace", async () => {
    stubApi(routes);
    renderTeam(<MyApprovalsPage />, MEMBER);
    await table();
    const filter = screen.getByLabelText("Workspace");
    expect([...(filter as HTMLSelectElement).options].map((o) => o.text)).toEqual([
      "All Workspaces",
      "Finance (current)",
      "Alpha",
      "Ops",
    ]);
    await userEvent.selectOptions(filter, OPS.id);
    expect(await rowTexts()).toEqual([
      expect.stringMatching(/^OpsRevoke all in Ops$/),
      expect.stringMatching(/^Opsread/),
    ]);
    expect(screen.getByRole("table", { name: "Your remembered approvals (1)" })).toBeTruthy();
  });

  it("hides ones that no longer apply behind a toggle, with Remove and Remove all", async () => {
    const calls = stubApi({
      ...routes,
      "POST /v1/me/approvals/remembered/revoke": [200, { revoked: 1 }],
    });
    renderTeam(<MyApprovalsPage />, MEMBER);
    expect((await rowTexts()).join(" ")).not.toMatch(/bash/);
    const toggle = screen.getByRole("switch", { name: "Show ones that no longer apply (1)" });
    expect(screen.queryByRole("button", { name: /Remove all that no longer apply/ })).toBeNull();
    await userEvent.click(toggle);
    const stale = must((await rowTexts()).find((r) => r.includes("bash")));
    expect(stale).toMatch(/No longer applies.*never remembered/);
    expect(screen.getByRole("button", { name: "Remove rule for bash in Ops" })).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Remove all that no longer apply" }));
    const text = await answerConfirm(
      /Remove 1 remembered approval that no longer applies/,
      "Remove all",
    );
    expect(text).toMatch(/Ops/);
    await screen.findByText("Removed 1 in Ops.");
    const post = must(calls.find((c) => c.method === "POST"));
    expect(post.headers.get("x-kaiju-team")).toBe(OPS.id);
    expect(JSON.parse(String(post.body))).toEqual({ ids: ["r-stale"] });
  });

  it("goes on past a Workspace that fails, reloads, and sums up per Workspace", async () => {
    const both = {
      rules: [
        rule("s-fin", { tool_glob: "bash", applies: false, ended_reason: STALE }),
        rule("s-ops", { ...inTeam(OPS), tool_glob: "bash", applies: false, ended_reason: STALE }),
        rule("s-ops2", { ...inTeam(OPS), tool_glob: "rm", applies: false, ended_reason: STALE }),
      ],
    };
    let posts = 0;
    const calls: { team: string | null }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit = {}) => {
        const team = new Headers(init.headers).get("x-kaiju-team");
        if (url === "/v1/me/approvals/remembered" && (init.method ?? "GET") === "GET") {
          calls.push({ team: null });
          return Response.json(both);
        }
        if (url === "/v1/me/time-zone") return Response.json({ time_zone: null });
        posts += 1;
        calls.push({ team });
        // The current Workspace (listed first) is being deleted; Ops still answers.
        return team === TEAM.id
          ? Response.json(
              { code: "workspace_pending_deletion", message: "This workspace is being deleted." },
              { status: 409 },
            )
          : Response.json({ revoked: 2 });
      }),
    );
    renderTeam(<MyApprovalsPage />, MEMBER);
    await userEvent.click(
      await screen.findByRole("switch", { name: "Show ones that no longer apply (3)" }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Remove all that no longer apply" }));
    await answerConfirm(/Remove 3 remembered approvals that no longer apply/, "Remove all");
    await screen.findByText(
      "Removed 2 in Ops; Finance: This workspace is being deleted. Nothing removed.",
    );
    expect(posts).toBe(2);
    // Listed again after the changes, whatever failed.
    expect(calls.filter((c) => c.team === null).length).toBeGreaterThanOrEqual(2);
  });

  it("revokes one in its own Workspace, not the active one", async () => {
    const calls = stubApi({ ...routes, "DELETE /v1/me/approvals/remembered/r-alpha": [204] });
    renderTeam(<MyApprovalsPage />, MEMBER);
    await userEvent.click(
      await screen.findByRole("button", { name: "Revoke rule for web_fetch in Alpha" }),
    );
    const text = await answerConfirm(
      /Revoke the remembered approval for web_fetch in Alpha/,
      "Revoke",
    );
    expect(text).toMatch(/asks again/);
    await screen.findByText("Revoked: web_fetch (until revoked) in Alpha.");
    const del = must(calls.find((c) => c.method === "DELETE"));
    expect(del.headers.get("x-kaiju-team")).toBe(ALPHA.id);
  });

  it("revokes all in one Workspace after a confirm that gives the count", async () => {
    const calls = stubApi({
      ...routes,
      "POST /v1/me/approvals/remembered/revoke": [200, { revoked: 2 }],
    });
    renderTeam(<MyApprovalsPage />, MEMBER);
    await userEvent.click(await screen.findByRole("button", { name: "Revoke all in Finance" }));
    await answerConfirm(/Revoke all 2 remembered approvals in Finance/, "Revoke all");
    await screen.findByText("Revoked 2 in Finance.");
    const post = must(calls.find((c) => c.method === "POST"));
    expect(post.headers.get("x-kaiju-team")).toBe(TEAM.id);
    expect(JSON.parse(String(post.body)).ids.sort()).toEqual(["r-1", "r-2"]);
    expect(screen.queryByRole("button", { name: /Revoke all$/ })).toBeNull();
  });

  it("shows an empty list and saves the time zone", async () => {
    const calls = stubApi({
      [LIST]: [200, { rules: [] }],
      "GET /v1/me/time-zone": [200, { time_zone: null }],
      "PUT /v1/me/time-zone": [200, { time_zone: "America/New_York" }],
    });
    renderTeam(<MyApprovalsPage />, MEMBER);
    expect(await screen.findByText(/Nothing remembered/)).toBeTruthy();
    const input = await screen.findByLabelText("Your time zone");
    await userEvent.clear(input);
    await userEvent.type(input, "America/New_York");
    await userEvent.click(screen.getByRole("button", { name: "Save time zone" }));
    await screen.findByText("Saved: America/New_York.");
    const put = must(calls.find((c) => c.method === "PUT"));
    expect(JSON.parse(String(put.body))).toEqual({ time_zone: "America/New_York" });
  });

  it("says so when nothing still applies", async () => {
    stubApi({
      [LIST]: [
        200,
        { rules: [rule("r-x", { tool_glob: "bash", applies: false, ended_reason: STALE })] },
      ],
      "GET /v1/me/time-zone": [200, { time_zone: null }],
    });
    renderTeam(<MyApprovalsPage />, MEMBER);
    expect(await screen.findByText(/None of your remembered approvals still applies/)).toBeTruthy();
    expect(screen.getByRole("switch", { name: "Show ones that no longer apply (1)" })).toBeTruthy();
  });

  it("has no axe violations (WCAG 2.1 A and AA)", async () => {
    stubApi(routes);
    const { container } = renderTeam(<MyApprovalsPage />, MEMBER);
    await table();
    await userEvent.click(screen.getByRole("switch", { name: /Show ones that no longer apply/ }));
    const result = await axe.run(container, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
      rules: { "color-contrast": { enabled: false } },
    });
    expect(result.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
  });
});
