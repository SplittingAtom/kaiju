// @vitest-environment happy-dom
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { must } from "../../../lib/testing/must";
import { expectNoAxeViolations } from "../../../lib/testing/axe";
import { answerConfirm, forbidNativeConfirm, renderSite, stubApi } from "../testing";
import { GalleryAgentEditor } from "./gallery-agent-editor";

/**
 * Editing a gallery agent (KOBE-494): the two-tab creator at site scope, Save draft with If-Match,
 * Publish after asking, the Customized badge, the site's models and connectors, Dangerous mode
 * for site admins.
 */
const BASE = "/v1/site/gallery/agents";
const ATTACHED = {
  key: "kaiju",
  generation: 2,
  customized: false,
  customized_at: null,
  customized_by: null,
  customized_from_generation: null,
  update_available: false,
};
const AGENT = {
  id: "a-1",
  scope: "gallery",
  slug: "kaiju",
  name: "Kaiju",
  status: "active",
  ownerUserId: null,
  currentVersion: 2,
  revision: 3,
  updatedAt: "2026-10-22T10:00:00Z",
  canEdit: true,
  canPublish: true,
  canExport: true,
  starters: [],
  frontmatter: { name: "Kaiju" },
  prompt: "From the repository.",
  gallery: ATTACHED,
};
const CUSTOMIZED = {
  ...ATTACHED,
  customized: true,
  customized_at: "2026-10-23T09:00:00Z",
  customized_by: "u-me",
  customized_from_generation: 2,
};
const OPTIONS = {
  models: {
    models: [{ alias: "fast", label: "Fast", model: "m", enabled: true, is_default: false }],
    default: null,
  },
  connectors: [],
};
const VERSIONS = {
  currentVersion: 2,
  versions: [
    { version: 2, published_by: null, published_at: "2026-10-20T10:00:00Z" },
    { version: 1, published_by: null, published_at: "2026-10-01T10:00:00Z" },
  ],
  nextBefore: null,
};

beforeEach(() => forbidNativeConfirm());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const READ = {
  [`GET ${BASE}/a-1`]: [200, { agent: AGENT }],
  [`GET ${BASE}/builder-options`]: [200, OPTIONS],
  [`GET ${BASE}/a-1/versions`]: [200, VERSIONS],
  // The live draft (KOBE-1031 over KOBE-1030's gallery routes).
  [`GET ${BASE}/a-1/draft/revisions`]: [
    200,
    { agent: AGENT, agentTurn: false, revisions: [], held: [] },
  ],
  // The Memory section reads the current version's setting (KOBE-646).
  [`GET ${BASE}/a-1/versions/2`]: [200, { version: VERSIONS.versions[0] }],
} as const;

describe("gallery agent editor", () => {
  it("opens the shared editor's sections with the site's models and the repository's versions", async () => {
    stubApi(READ);
    renderSite(<GalleryAgentEditor agentId="a-1" />);
    // The same five sections as the Agents page and the team console (KOBE-1031, AB-12).
    const list = await screen.findByRole("tablist", { name: "Agent editor" });
    expect(
      within(list)
        .getAllByRole("tab")
        .map((t) => t.textContent),
    ).toEqual(["Overview", "Instructions", "Capabilities", "Test", "History"]);
    expect(
      within(screen.getByRole("tabpanel", { name: "Overview" })).getByText("Gallery"),
    ).toBeTruthy();
    await userEvent.click(screen.getByRole("tab", { name: "Instructions" }));
    const instructions = screen.getByRole("tabpanel", { name: "Instructions" });
    expect(
      (within(instructions).getByLabelText("System prompt") as HTMLTextAreaElement).value,
    ).toBe("From the repository.");
    expect(screen.queryByText("Customized")).toBeNull();
    expect(screen.getByText(/Saving a change marks it Customized/)).toBeTruthy();
    await userEvent.click(screen.getByRole("tab", { name: "Capabilities" }));
    const behaviour = screen.getByRole("tabpanel", { name: "Capabilities" });
    await within(behaviour).findByRole("option", { name: "Fast" });
    // Site admins may choose Dangerous mode (the server checks it again).
    expect(within(behaviour).getByRole("option", { name: /Dangerous/ })).toBeTruthy();
    expect(await screen.findByText("v2 (current)")).toBeTruthy();
    expect(screen.getAllByText("Repository")).toHaveLength(2);
  });

  it("saves the draft with If-Match and shows Customized", async () => {
    const saved = {
      agent: { ...AGENT, revision: 4, prompt: "Edited.", gallery: CUSTOMIZED },
    };
    const calls = stubApi({ ...READ, [`PUT ${BASE}/a-1`]: [200, saved] });
    renderSite(<GalleryAgentEditor agentId="a-1" />);
    const prompt = await screen.findByLabelText("System prompt");
    await userEvent.clear(prompt);
    await userEvent.type(prompt, "Edited.");
    expect(screen.getByRole("button", { name: "Publish…" }).hasAttribute("disabled")).toBe(true);
    await userEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await screen.findByText("Draft saved.");
    const put = must(calls.find((c) => c.method === "PUT"));
    expect(put.url).toBe(`${BASE}/a-1`);
    expect(put.headers.get("if-match")).toBe('"3"');
    expect(JSON.parse(String(put.body))).toMatchObject({ prompt: "Edited." });
    expect(screen.getByText("Customized")).toBeTruthy();
    // Re-attaching is offered at any time from the editor.
    expect(screen.getByText(/Kaiju is customized: releases no longer update it/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Reset to repository (Kaiju)" })).toBeTruthy();
  });

  it("resets a customized agent to the repository after asking", async () => {
    const customized = { ...AGENT, revision: 4, prompt: "Edited.", gallery: CUSTOMIZED };
    const reset = { ...AGENT, revision: 5, currentVersion: 4, gallery: ATTACHED };
    const calls = stubApi({
      ...READ,
      [`GET ${BASE}/a-1`]: [200, { agent: customized }],
      [`POST ${BASE}/a-1/reset`]: [200, { agent: reset }],
    });
    renderSite(<GalleryAgentEditor agentId="a-1" />);
    await userEvent.click(
      await screen.findByRole("button", { name: "Reset to repository (Kaiju)" }),
    );
    await answerConfirm("Reset Kaiju to the repository definition?", "Reset to repository");
    await waitFor(() => expect(screen.queryByText("Customized")).toBeNull());
    expect((screen.getByLabelText("System prompt") as HTMLTextAreaElement).value).toBe(
      "From the repository.",
    );
    expect(calls.filter((c) => c.method === "POST").map((c) => c.url)).toEqual([
      `${BASE}/a-1/reset`,
    ]);
  });

  it("publishes after asking and reloads the agent and its history", async () => {
    const published = { ...AGENT, currentVersion: 3, gallery: CUSTOMIZED };
    const calls = stubApi({
      ...READ,
      [`GET ${BASE}/a-1`]: [
        [200, { agent: AGENT }],
        [200, { agent: published }],
      ],
      [`POST ${BASE}/a-1/publish`]: [
        201,
        {
          agent: published,
          version: { version: 3, published_by: "u-me", published_at: "2026-10-23T10:00:00Z" },
        },
      ],
    });
    renderSite(<GalleryAgentEditor agentId="a-1" />);
    await userEvent.click(await screen.findByRole("button", { name: "Publish…" }));
    await answerConfirm("Publish Kaiju to every team?", "Cancel");
    expect(calls.some((c) => c.method === "POST")).toBe(false);
    await userEvent.click(screen.getByRole("button", { name: "Publish…" }));
    await answerConfirm("Publish Kaiju to every team?", "Publish");
    await screen.findByText("Published v3.");
    const post = must(calls.find((c) => c.method === "POST"));
    expect(post.headers.get("if-match")).toBe('"3"');
    await waitFor(() => expect(screen.getByText("Customized")).toBeTruthy());
    expect(screen.getByText("Current version: v3.")).toBeTruthy();
  });

  it("runs Orbit in a Workspace the admin picks when Publish needs it (KOBE-1033)", async () => {
    const calls = stubApi({
      ...READ,
      [`POST ${BASE}/a-1/publish`]: [
        [
          409,
          {
            code: "orbit_team_required",
            message:
              "This version needs an Orbit run: choose a Workspace you belong to to run it in.",
          },
        ],
        [202, { eval: { id: "e-1", status: "pending" } }],
      ],
      // KOBE-1038 (AB-20): the cost of a run in the chosen Workspace.
      [`GET ${BASE}/a-1/publish-plan?orbitTeamId=t-2`]: [
        200,
        {
          orbit: {
            estimate: {
              cost_usd: 0.3,
              minutes: 5,
              samples: 5,
              scenarios: 0,
              cases: 0,
              basis: "suite_size",
            },
          },
        },
      ],
      "GET /v1/me/teams": [
        200,
        {
          teams: [
            { id: "t-1", slug: "finance", name: "Finance", role: "team_admin" },
            { id: "t-2", slug: "sales", name: "Sales", role: "member" },
          ],
        },
      ],
    });
    renderSite(<GalleryAgentEditor agentId="a-1" />);
    await userEvent.click(await screen.findByRole("button", { name: "Publish…" }));
    await answerConfirm("Publish Kaiju to every team?", "Publish");
    const dialog = await screen.findByRole("dialog", { name: "Orbit safety check for Kaiju" });
    await userEvent.selectOptions(await within(dialog).findByLabelText("Run Orbit in"), "t-2");
    await within(dialog).findByText(
      "The run costs ≈ $0.30, ≈ 5 min, charged to your model budget in that Workspace.",
    );
    await expectNoAxeViolations(dialog);
    await userEvent.click(within(dialog).getByRole("button", { name: "Run Orbit and publish" }));
    await screen.findByText("Orbit is running; the version is published when it passes.");
    const posts = calls.filter((c) => c.method === "POST");
    expect(JSON.parse(String(posts[1]?.body))).toEqual({
      orbitTeamId: "t-2",
      rerun: true,
      confirmOrbit: true,
    });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("keeps an archived agent read-only", async () => {
    stubApi({
      ...READ,
      [`GET ${BASE}/a-1`]: [200, { agent: { ...AGENT, archivedAt: "2026-10-02T10:00:00Z" } }],
    });
    renderSite(<GalleryAgentEditor agentId="a-1" />);
    await screen.findByText(/archived, so it can't be changed/);
    expect(screen.queryByRole("button", { name: "Save draft" })).toBeNull();
  });

  it("changes the memory setting as a new version, like the team builder (KOBE-646)", async () => {
    const changed = { ...AGENT, currentVersion: 3, gallery: CUSTOMIZED };
    const calls = stubApi({
      ...READ,
      [`GET ${BASE}/a-1`]: [
        [200, { agent: AGENT }],
        [200, { agent: changed }],
      ],
      [`GET ${BASE}/a-1/versions/3`]: [
        200,
        {
          version: {
            version: 3,
            published_by: "u-me",
            published_at: "2026-10-23T10:00:00Z",
            memory: "notes_only",
          },
        },
      ],
      [`POST ${BASE}/a-1/memory`]: [
        201,
        {
          agent: changed,
          version: { version: 3, published_by: "u-me", published_at: "2026-10-23T10:00:00Z" },
        },
      ],
    });
    renderSite(<GalleryAgentEditor agentId="a-1" />);
    // The published version's setting (the draft's own is "Memory in the draft", KOBE-1031).
    const version = await screen.findByRole("group", { name: "Memory for this agent" });
    const all = (await within(version).findByRole("radio", {
      name: "All memory",
    })) as HTMLInputElement;
    await waitFor(() => expect(all.checked).toBe(true));
    await userEvent.click(within(version).getByRole("radio", { name: "Notes only" }));
    await userEvent.click(screen.getByRole("button", { name: "Save as a new version" }));
    await screen.findByText("Memory set to notes only in v3.");
    const post = must(calls.find((c) => c.method === "POST"));
    expect(JSON.parse(String(post.body))).toEqual({ memory: "notes_only" });
    expect(screen.getByText("Current version: v3.")).toBeTruthy();
    await waitFor(() =>
      expect(
        (
          within(screen.getByRole("group", { name: "Memory for this agent" })).getByRole("radio", {
            name: "Notes only",
          }) as HTMLInputElement
        ).checked,
      ).toBe(true),
    );
  });

  it("keeps the memory setting read-only on an archived agent", async () => {
    stubApi({
      ...READ,
      [`GET ${BASE}/a-1`]: [200, { agent: { ...AGENT, archivedAt: "2026-10-02T10:00:00Z" } }],
    });
    renderSite(<GalleryAgentEditor agentId="a-1" />);
    const off = (await screen.findByRole("radio", { name: "Off" })) as HTMLInputElement;
    expect(off.disabled).toBe(true);
    expect(screen.queryByRole("button", { name: "Save as a new version" })).toBeNull();
  });
});
