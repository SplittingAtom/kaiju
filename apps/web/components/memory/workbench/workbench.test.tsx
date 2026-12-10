// @vitest-environment happy-dom
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stashPrompt } from "../../../lib/memory/workbench-api";
import { SiteMemoryPage } from "../../admin/site/memory-page";
import { TeamMemoryPage } from "../../admin/team/memory-page";
import {
  TEAM,
  forbidNativeConfirm,
  renderSite,
  renderTeam,
  stubApi,
  type RecordedCall,
} from "../../admin/testing";
import { MyMemoryPage } from "../../me/my-memory-page";

/**
 * KOBE-958 (MWB-3): the Memory Workbench in My memory, the Workspace console and the Site console.
 * ac-1 three placements with the right viewpoints and the hidden personal count for admins; ac-2
 * fix in place re-runs the preview, only where the viewer may change the memory; ac-3 axe.
 */
const ME_PREVIEW = "POST /v1/memory/workbench/preview";
const TEAM_PREVIEW = "POST /v1/team/memory/workbench/preview";
const SITE_PREVIEW = "POST /v1/site/memory/workbench/preview";
const AGENTS = "GET /v1/agents/runnable?limit=200";
const PROJECTS = "GET /v1/projects";
const MEMBERS = "GET /v1/team/members";
const OTHER_TEAM = "00000000-0000-4000-8000-0000000000b2";
const RUN = "00000000-0000-4000-8000-0000000000aa";
const MEMBER_ID = "00000000-0000-4000-8000-0000000000c1";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const wire = (
  n: number,
  scope: string,
  statement: string,
  extra: Record<string, unknown> = {},
) => ({
  id: id(n),
  version: 1,
  scope,
  kind: "fact",
  statement,
  policy: false,
  pinned: false,
  provenance: { actor_kind: "user", as_of: null, saved_on: "2026-12-01" },
  ...extra,
});
const SCORE = {
  textRank: 0.4,
  trigram: 0.2,
  trigramWeighted: 0.06,
  recency: 0.9,
  recencyWeighted: 0.09,
  vector: { similarity: 0.81, best: 0.85, rank: 1, score: 0.6, weighted: 1.2 },
  preferenceBonus: 0,
  stickyBonus: 0,
  total: 1.75,
};
const MINE = wire(1, "user", "I prefer tea over coffee.");
const DEPLOY = wire(2, "team", "Deploys are on Tuesdays.");
const WIKI = wire(3, "site", "The wiki lives on the intranet.");
const POLICY = wire(4, "site", "Customer data stays in the EU.", { policy: true });

function result(over: Record<string, unknown> = {}) {
  return {
    viewpoint: "self",
    query: { text: "deploy", words: ["deploy"], sticky: 0, source: "fresh" },
    agent: { setting: "all", notes: true, semantic: true, policy: true },
    budget: { bytes: 8192, siteBytes: 8192, overridden: false, used: 412 },
    placement: "per_message",
    candidates: [
      {
        item: POLICY,
        layer: "policy",
        status: "active",
        verdict: "picked",
        reason: "Site Policy is always given.",
        eligibleBy: [],
        matchedWords: [],
      },
      {
        item: DEPLOY,
        layer: "team",
        status: "active",
        verdict: "picked",
        reason: "Matched the prompt.",
        score: SCORE,
        eligibleBy: ["keyword", "meaning"],
        matchedWords: ["deploy"],
      },
      {
        item: WIKI,
        layer: "site",
        status: "active",
        verdict: "not_eligible",
        reason: "No word of the prompt matched and it is not close in meaning.",
        score: { ...SCORE, textRank: 0, total: 0.1 },
        eligibleBy: [],
        matchedWords: [],
      },
      {
        item: MINE,
        layer: "user",
        status: "active",
        verdict: "did_not_fit",
        reason: "It matched but the budget was full.",
        score: SCORE,
        eligibleBy: ["keyword"],
        matchedWords: ["tea"],
      },
    ],
    picked: [
      { item: POLICY, layer: "policy", bytes: 150 },
      { item: DEPLOY, layer: "team", bytes: 262 },
    ],
    omittedCount: 1,
    heldCount: 0,
    notRead: {},
    hidden: null,
    rendered: { known: "", held: "", picks: "- Deploys are on Tuesdays.", dropped: 0 },
    notes: {
      enabled: true,
      files: [
        {
          scope: "user",
          path: "MEMORY.md",
          sent: true,
          version: 3,
          lines: 240,
          cutAfterLine: 200,
          content: "x",
        },
      ],
      topics: [{ scope: "user", path: "topics/food.md" }],
    },
    vectors: { status: "used", waited: false },
    recall: [{ item: DEPLOY, layer: "team" }],
    weights: {
      trigram: 0.3,
      recency: 0.1,
      recencyDays: 180,
      vector: 2,
      preferenceBonus: 0.5,
      stickyBonus: 0.2,
      laneFloorBytes: 1024,
    },
    ...over,
  };
}

const SHARED = {
  ...result({ viewpoint: "all_members" }),
  hidden: { verdict: "hidden", personalMemories: 3, portableMemories: 1, personalNotes: 2 },
};
const PICKERS = {
  [AGENTS]: [
    200,
    {
      agents: [
        { id: id(50), name: "Helper", scope: "team" },
        { id: id(51), name: "Mine", scope: "personal" },
        { id: id(52), name: "Gallery bot", scope: "gallery" },
      ],
    },
  ],
  [PROJECTS]: [200, { projects: [] }],
  [MEMBERS]: [
    200,
    {
      members: [
        {
          userId: MEMBER_ID,
          name: "Bea",
          email: "bea@x.io",
          role: "member",
          joinedAt: "2026-01-01",
        },
      ],
    },
  ],
} as const;

const bodyOf = (c: RecordedCall | undefined) =>
  JSON.parse(String(c?.body)) as Record<string, unknown>;
const previews = (calls: RecordedCall[], route: string) =>
  calls.filter((c) => `${c.method} ${c.url}` === route);

beforeEach(() => {
  forbidNativeConfirm();
  window.history.replaceState(null, "", "/");
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.sessionStorage.clear();
});

async function openWorkbench() {
  await userEvent.click(await screen.findByRole("tab", { name: "Workbench" }));
}

async function preview(prompt = "how do we deploy?") {
  await userEvent.type(screen.getByLabelText(/^Prompt/), prompt);
  await userEvent.click(screen.getByRole("button", { name: "Preview" }));
  return screen.findByRole("region", { name: "Preview results" });
}

describe("My memory › Workbench (ac-1: the member's own view)", () => {
  it("previews the member's own full view and shows picked, not picked, notes and recall", async () => {
    const calls = stubApi({ ...PICKERS, [ME_PREVIEW]: [200, result()] });
    renderTeam(<MyMemoryPage />, { role: "member", permissions: ["team.chat"] });
    await openWorkbench();
    // No viewpoint toggle in your own view; personal agents are offered (yours).
    expect(screen.queryByRole("group", { name: /Whose view/ })).toBeNull();
    expect(await screen.findByRole("option", { name: "Mine (yours)" })).toBeTruthy();
    await userEvent.selectOptions(screen.getByLabelText(/^Agent/), "Gallery bot");
    await userEvent.selectOptions(screen.getByLabelText(/^Budget/), "12");
    const results = await preview();

    const sent = previews(calls, ME_PREVIEW);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.headers.get("x-kaiju-team")).toBe(TEAM.id);
    expect(bodyOf(sent[0])).toEqual({
      prompt: "how do we deploy?",
      agent: { scope: "site", id: id(52) },
      budget_kib: 12,
    });

    // Picked, in delivery order per layer, with bytes against the budget.
    const r = within(results);
    expect(r.getByRole("heading", { name: "Picked (2)" })).toBeTruthy();
    expect(r.getByRole("meter", { name: "Budget used" })).toBeTruthy();
    expect(r.getByText("Bytes used: 412 B of 8.0 KiB")).toBeTruthy();
    const policy = r.getByRole("list", { name: "Picked: Site Policy" });
    expect(within(policy).getByText("Customer data stays in the EU.")).toBeTruthy();
    const ws = r.getByRole("list", { name: "Picked: Workspace" });
    expect(within(ws).getByText("262 B")).toBeTruthy();
    expect(r.getByText("1 more could have been picked but did not fit.")).toBeTruthy();

    // Not picked: every candidate with its reason chip and sentence; filters by reason and layer.
    const out = r.getByRole("list", { name: "Not picked" });
    expect(within(out).getAllByRole("listitem")).toHaveLength(2);
    expect(within(out).getByText("No word or meaning matched")).toBeTruthy();
    expect(within(out).getByText("It matched but the budget was full.")).toBeTruthy();
    await userEvent.click(r.getByRole("button", { name: "Did not fit the budget (1)" }));
    expect(within(out).getAllByRole("listitem")).toHaveLength(1);
    await userEvent.selectOptions(r.getByLabelText("Reason"), "");
    await userEvent.selectOptions(r.getByLabelText("Layer"), "site");
    expect(within(out).getByText("The wiki lives on the intranet.")).toBeTruthy();
    expect(within(out).getAllByRole("listitem")).toHaveLength(1);

    // Notes with the 200-line cut; topics available to recall; recall; no hidden count here.
    expect(r.getByText("Sent: 240 lines, cut after line 200.")).toBeTruthy();
    expect(r.getByText(/Available to recall, not sent: topics\/food.md/)).toBeTruthy();
    expect(within(r.getByRole("list", { name: "Recall" })).getAllByRole("listitem")).toHaveLength(
      1,
    );
    expect(r.queryByText(/hidden/)).toBeNull();
    expect(r.getByText("Meaning search was used.")).toBeTruthy();

    // The rendered block is one click away.
    await userEvent.click(r.getByRole("button", { name: "Show the block as the agent gets it" }));
    expect(r.getByLabelText("Memory block").textContent).toContain("Deploys are on Tuesdays.");
  });

  it("opens a Details expander with the score parts and matched words", async () => {
    stubApi({ ...PICKERS, [ME_PREVIEW]: [200, result()] });
    renderTeam(<MyMemoryPage />, { role: "member", permissions: ["team.chat"] });
    await openWorkbench();
    const results = within(await preview());
    const details = results.getAllByRole("button", { name: "Details: Deploys are on Tuesdays." });
    await userEvent.click(must(details[0]));
    expect(details[0]?.getAttribute("aria-expanded")).toBe("true");
    expect(results.getAllByText("Matched words: deploy.")[0]).toBeTruthy();
    expect(
      results.getByText(/similarity 0.81 against the best 0.85 \(rank 2\) → 1.2/),
    ).toBeTruthy();
    expect(
      results.getByText(/Can be picked because: words matched, close in meaning/),
    ).toBeTruthy();
  });

  it("says why a preview was refused", async () => {
    stubApi({
      ...PICKERS,
      [ME_PREVIEW]: [
        429,
        {
          code: "rate_limited",
          message: "Too many memory previews. Wait a minute and try again.",
        },
      ],
    });
    renderTeam(<MyMemoryPage />, { role: "member", permissions: ["team.chat"] });
    await openWorkbench();
    await userEvent.type(screen.getByLabelText(/^Prompt/), "x");
    await userEvent.click(screen.getByRole("button", { name: "Preview" }));
    // The limit names itself: the server's sentence, as sent.
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Too many memory previews. Wait a minute and try again.",
    );
  });

  it("asks for a prompt and puts focus on it", async () => {
    const calls = stubApi({ ...PICKERS, [ME_PREVIEW]: [200, result()] });
    renderTeam(<MyMemoryPage />, { role: "member", permissions: ["team.chat"] });
    await openWorkbench();
    await userEvent.click(screen.getByRole("button", { name: "Run recall" }));
    expect(await screen.findByText("Type a prompt to preview.")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByLabelText(/^Prompt/));
    expect(previews(calls, ME_PREVIEW)).toHaveLength(0);
  });

  it("says when the message's text didn't arrive, and previews nothing until asked", async () => {
    // A reload (or storage off): the run id is in the address, the text is gone.
    window.history.replaceState(null, "", `/me/memory?tab=workbench&run=${RUN}`);
    const calls = stubApi({ ...PICKERS, [ME_PREVIEW]: [200, result()] });
    renderTeam(<MyMemoryPage />, { role: "member", permissions: ["team.chat"] });
    expect(
      await screen.findByText(/Your message couldn't be loaded; type a prompt or run without one/),
    ).toBeTruthy();
    expect(screen.queryByText(/Started from your message/)).toBeNull();
    expect(previews(calls, ME_PREVIEW)).toHaveLength(0);
    await userEvent.type(screen.getByLabelText(/^Prompt/), "deploys");
    await userEvent.click(screen.getByRole("button", { name: "Preview" }));
    await waitFor(() => expect(previews(calls, ME_PREVIEW)).toHaveLength(1));
    expect(bodyOf(previews(calls, ME_PREVIEW)[0])).toEqual({
      prompt: "deploys",
      source_run_id: RUN,
    });
  });

  it("starts from a message: Why these memories? hands over the prompt and run (MW-9)", async () => {
    stashPrompt(RUN, "what did we decide about deploys?");
    window.history.replaceState(null, "", `/me/memory?tab=workbench&run=${RUN}`);
    const calls = stubApi({
      ...PICKERS,
      [ME_PREVIEW]: [200, result({ query: { text: "", words: [], sticky: 2, source: "message" } })],
    });
    renderTeam(<MyMemoryPage />, { role: "member", permissions: ["team.chat"] });
    expect(screen.getByRole("tab", { name: "Workbench" }).getAttribute("aria-selected")).toBe(
      "true",
    );
    await screen.findByRole("region", { name: "Preview results" });
    expect(bodyOf(previews(calls, ME_PREVIEW)[0])).toEqual({
      prompt: "what did we decide about deploys?",
      source_run_id: RUN,
    });
    expect(screen.getByText(/Started from your message, as its conversation is now/)).toBeTruthy();
    // Back to the prompt alone.
    await userEvent.click(screen.getByRole("button", { name: "Use the prompt alone" }));
    await userEvent.click(screen.getByRole("button", { name: "Preview" }));
    await waitFor(() => expect(previews(calls, ME_PREVIEW)).toHaveLength(2));
    expect(bodyOf(previews(calls, ME_PREVIEW)[1])).toEqual({
      prompt: "what did we decide about deploys?",
    });
  });
});

describe("Workspace console › Memory › Workbench (ac-1: all members or a member)", () => {
  it("is for curators only", () => {
    stubApi({});
    renderTeam(<TeamMemoryPage />, { role: "member", permissions: [] });
    expect(screen.queryByRole("tab", { name: "Workbench" })).toBeNull();
  });

  it("toggles the viewpoint and shows the hidden personal count", async () => {
    const calls = stubApi({ ...PICKERS, [TEAM_PREVIEW]: [200, SHARED] });
    renderTeam(<TeamMemoryPage />, { permissions: ["team.memory.curate"] });
    await openWorkbench();
    // Personal agents never in a shared view.
    await screen.findByRole("option", { name: "Helper" });
    expect(screen.queryByRole("option", { name: "Mine (yours)" })).toBeNull();
    const results = within(await preview());
    expect(bodyOf(previews(calls, TEAM_PREVIEW)[0])).toEqual({
      prompt: "how do we deploy?",
      viewpoint: { kind: "all_members" },
    });
    expect(
      results.getByText(
        "3 personal memories, 1 memory from all workspaces, 2 personal notes hidden. Members see their own in My memory › Workbench.",
      ),
    ).toBeTruthy();

    await userEvent.click(screen.getByRole("radio", { name: "A member" }));
    await userEvent.selectOptions(await screen.findByLabelText(/^Member/), "Bea");
    await userEvent.click(screen.getByRole("button", { name: "Preview" }));
    await waitFor(() => expect(previews(calls, TEAM_PREVIEW)).toHaveLength(2));
    expect(bodyOf(previews(calls, TEAM_PREVIEW)[1])).toMatchObject({
      viewpoint: { kind: "member", user_id: MEMBER_ID },
    });
  });

  it("fixes a Workspace memory in place and runs the preview again (ac-2)", async () => {
    const full = {
      id: DEPLOY.id,
      scope: "team",
      kind: "fact",
      status: "active",
      statement: DEPLOY.statement,
      tags: ["ops"],
      pinned: false,
      policy: false,
      as_of: null,
      version: 1,
      updated_at: "2026-12-01T09:00:00Z",
    };
    const calls = stubApi({
      ...PICKERS,
      [TEAM_PREVIEW]: [200, SHARED],
      [`GET /v1/memory/semantic/items/team/${DEPLOY.id}`]: [200, full],
      [`POST /v1/memory/semantic/items/team/${DEPLOY.id}/archive`]: [
        200,
        { ...full, status: "archived", version: 2 },
      ],
      [`POST /v1/memory/semantic/items/team/${DEPLOY.id}/pin`]: [
        200,
        { ...full, pinned: true, version: 2 },
      ],
    });
    const gate = gatePreviews(TEAM_PREVIEW);
    renderTeam(<TeamMemoryPage />, { permissions: ["team.memory.curate"] });
    await openWorkbench();
    const region = await preview();
    const results = within(region);
    // Site memories and Policy are not the Workspace console's to change; a Workspace memory is.
    expect(results.queryByRole("button", { name: /^Change: The wiki/ })).toBeNull();
    expect(results.queryByRole("button", { name: /^Change: Customer data/ })).toBeNull();
    await userEvent.click(
      must(results.getAllByRole("button", { name: "Change: Deploys are on Tuesdays." })[0]),
    );
    const editor = await screen.findByRole("list", { name: "Change Deploys are on Tuesdays." });
    expect(within(editor).getByText("ops")).toBeTruthy();
    gate.hold();
    await userEvent.click(within(editor).getByRole("button", { name: /^Pin:/ }));
    expect(await screen.findByText("Pinned.")).toBeTruthy();
    // The re-run is held at the gate (recorded once it passes).
    expect(await screen.findByText("Previewing…")).toBeTruthy();
    // While it runs again the old answer is busy, dimmed and its actions are off.
    expect(region.getAttribute("aria-busy")).toBe("true");
    expect(region.className).toContain("opacity-60");
    // Inside a disabled fieldset (the browser turns every control in it off).
    const off = (el: HTMLElement) =>
      (el.closest("fieldset") as HTMLFieldSetElement | null)?.disabled === true;
    expect(off(within(editor).getByRole("button", { name: /^Pin:/ }))).toBe(true);
    expect(off(screen.getByRole("button", { name: "Undo" }))).toBe(true);
    gate.release();
    await waitFor(() => expect(previews(calls, TEAM_PREVIEW)).toHaveLength(2));
    // Then focus is on the changed memory's row, still in Picked.
    await waitFor(() =>
      expect(document.activeElement?.getAttribute("data-workbench-item")).toBe(DEPLOY.id),
    );
    expect(region.getAttribute("aria-busy")).toBeNull();
    const pin = calls.find((c) => c.url.endsWith("/pin"));
    expect(pin?.headers.get("x-kaiju-team")).toBe(TEAM.id);
    expect(bodyOf(previews(calls, TEAM_PREVIEW)[1])).toEqual(
      bodyOf(previews(calls, TEAM_PREVIEW)[0]),
    );
  });

  it("puts focus on Picked when the changed memory leaves the results", async () => {
    const full = {
      id: DEPLOY.id,
      scope: "team",
      kind: "fact",
      status: "active",
      statement: DEPLOY.statement,
      tags: [],
      pinned: false,
      policy: false,
      as_of: null,
      version: 1,
      updated_at: "2026-12-01T09:00:00Z",
    };
    const without = {
      ...SHARED,
      candidates: SHARED.candidates.filter((c) => c.item.id !== DEPLOY.id),
      picked: SHARED.picked.filter((p) => p.item.id !== DEPLOY.id),
      recall: [],
    };
    const calls = stubApi({
      ...PICKERS,
      [TEAM_PREVIEW]: [
        [200, SHARED],
        [200, without],
      ],
      [`GET /v1/memory/semantic/items/team/${DEPLOY.id}`]: [200, full],
      [`POST /v1/memory/semantic/items/team/${DEPLOY.id}/archive`]: [
        200,
        { ...full, status: "archived", version: 2 },
      ],
    });
    renderTeam(<TeamMemoryPage />, { permissions: ["team.memory.curate"] });
    await openWorkbench();
    const results = within(await preview());
    await userEvent.click(
      must(results.getAllByRole("button", { name: "Change: Deploys are on Tuesdays." })[0]),
    );
    const editor = await screen.findByRole("list", { name: "Change Deploys are on Tuesdays." });
    await userEvent.click(within(editor).getByRole("button", { name: /^Archive:/ }));
    await waitFor(() => expect(previews(calls, TEAM_PREVIEW)).toHaveLength(2));
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Picked (1)" })),
    );
  });

  it("has no axe violations (WCAG 2.1 A and AA)", async () => {
    stubApi({ ...PICKERS, [TEAM_PREVIEW]: [200, SHARED] });
    const { container } = renderTeam(<TeamMemoryPage />, { permissions: ["team.memory.curate"] });
    await openWorkbench();
    const results = within(await preview());
    await userEvent.click(must(results.getAllByRole("button", { name: /^Details:/ })[0]));
    await userEvent.click(
      results.getByRole("button", { name: "Show the block as the agent gets it" }),
    );
    const found = await axe.run(container, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
      rules: { "color-contrast": { enabled: false } },
    });
    expect(found.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
  });
});

describe("Site console › Memory › Workbench (ac-1: a Workspace, or Site layers only)", () => {
  const MY_TEAMS = {
    "GET /v1/me/teams": [
      200,
      {
        activeTeamId: TEAM.id,
        lastTeamId: TEAM.id,
        teams: [
          { id: TEAM.id, slug: "fin", name: "Finance", role: "member" },
          { id: OTHER_TEAM, slug: "ops", name: "Ops", role: "member" },
          { id: id(99), slug: "registry", name: "Registry", role: "member", registry: true },
        ],
      },
    ],
  } as const;

  it("previews the active Workspace by default, another one, or Site layers only", async () => {
    const calls = stubApi({
      ...MY_TEAMS,
      ...PICKERS,
      [SITE_PREVIEW]: [
        [200, SHARED],
        [200, SHARED],
        [
          200,
          {
            ...result({
              viewpoint: "site_layers",
              vectors: { status: "no_workspace", waited: false },
            }),
            notes: { enabled: false, files: [], topics: [] },
          },
        ],
      ],
    });
    renderSite(<SiteMemoryPage />, "admin");
    await openWorkbench();
    const workspace = await screen.findByLabelText(/^Workspace/);
    expect(
      within(workspace)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["Finance", "Ops", "Site layers only"]);
    const results = within(await preview());
    expect(bodyOf(previews(calls, SITE_PREVIEW)[0])).toEqual({
      prompt: "how do we deploy?",
      viewpoint: { kind: "all_members" },
      workspace_id: TEAM.id,
    });
    expect(results.getByText(/3 personal memories/)).toBeTruthy();

    // Another Workspace: no agent, project or member pickers (they read the active one).
    await userEvent.selectOptions(workspace, "Ops");
    expect(screen.queryByLabelText(/^Agent/)).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Preview" }));
    await waitFor(() => expect(previews(calls, SITE_PREVIEW)).toHaveLength(2));
    expect(bodyOf(previews(calls, SITE_PREVIEW)[1])).toMatchObject({ workspace_id: OTHER_TEAM });

    // Site layers only: keyword search only, said up front and in the answer.
    await userEvent.selectOptions(workspace, "Site layers only");
    expect(
      screen.getByText("Site layers only uses keyword search: meaning search needs a workspace."),
    ).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Preview" }));
    await waitFor(() => expect(previews(calls, SITE_PREVIEW)).toHaveLength(3));
    expect(bodyOf(previews(calls, SITE_PREVIEW)[2])).toEqual({
      prompt: "how do we deploy?",
      site_layers_only: true,
    });
    expect(
      await screen.findByText(
        "Site layers only uses keyword search: meaning search needs a workspace to pay for it.",
      ),
    ).toBeTruthy();
  });

  it("lets Site admins change Site memories and Policy, stewards Site memories only", async () => {
    stubApi({ ...MY_TEAMS, ...PICKERS, [SITE_PREVIEW]: [200, SHARED] });
    renderSite(<SiteMemoryPage />, "user", ["memory_steward"]);
    await openWorkbench();
    const results = within(await preview());
    expect(
      results.getByRole("button", { name: "Change: The wiki lives on the intranet." }),
    ).toBeTruthy();
    expect(results.queryByRole("button", { name: /^Change: Customer data/ })).toBeNull();
    expect(results.queryByRole("button", { name: /^Change: Deploys/ })).toBeNull();
  });
});

/**
 * Holds the next answers of `route` until `release()` once `hold()` is called, so a test sees the
 * page while the preview runs again. Call after `stubApi`.
 */
function gatePreviews(route: string) {
  const inner = globalThis.fetch;
  let gate: Promise<void> | null = null;
  let open = () => {};
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    if (`${init.method ?? "GET"} ${url}` === route && gate !== null) await gate;
    return inner(url, init);
  });
  return {
    hold: () => {
      gate = new Promise<void>((resolve) => (open = resolve));
    },
    release: () => {
      gate = null;
      open();
    },
  };
}

function must<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("missing");
  return value;
}
