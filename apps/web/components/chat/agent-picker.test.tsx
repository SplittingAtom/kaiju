// @vitest-environment happy-dom
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeKaiju } from "../../lib/chat/testing/fake-kaiju";
import { must } from "../../lib/testing/must";
import {
  agentChoices,
  chatRequests,
  chooseModel,
  composer,
  modelValue,
  openApp,
  queryAgentChip,
} from "./testing";

/**
 * KOBE-122: choosing an agent for a new conversation. The list is the server's runnable set
 * (suspended and archived agents are never in it); a pinned model locks the model picker.
 */
let fake: FakeKaiju;

beforeEach(() => {
  sessionStorage.clear();
  fake = new FakeKaiju();
  fake.teamModels.push(
    { alias: "kimi", label: "Kimi K2.7 Code", enabled: true, is_default: true },
    { alias: "glm", label: "GLM 5.3", enabled: true, is_default: false },
  );
  fake.runnableAgents.push(
    {
      id: "a-ledger",
      scope: "team",
      name: "Ledger Bot",
      description: "Reconciles books",
      model: null,
    },
    {
      id: "a-pinned",
      scope: "gallery",
      name: "Pinned Bot",
      description: "Always GLM",
      model: "glm",
    },
    { id: "a-mine", scope: "personal", name: "My Helper", model: null },
  );
  vi.stubGlobal("fetch", fake.fetch);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const group = agentChoices;
const modelSelect = () =>
  screen.findByRole("combobox", {
    name: "Model for this conversation",
  }) as Promise<HTMLButtonElement>;

describe("agent picker", () => {
  it("lists No agent (selected) and the runnable agents with description and pinned model", async () => {
    openApp(fake);
    const radios = within(await group()).getAllByRole("radio") as HTMLInputElement[];
    expect(radios.map((r) => r.closest("label")?.textContent)).toEqual([
      "No agentA plain conversation",
      "My HelperPersonal",
      "Ledger BotTeamReconciles books",
      "Pinned BotBuilt-inAlways GLMModel: GLM 5.3",
    ]);
    expect(radios[0]?.checked).toBe(true);
    const read = fake.requests.find((r) => r.path.startsWith("/v1/agents/runnable"));
    expect(read?.team).toBe(fake.teamId);
  });

  it("KOBE-297: shows each agent's origin and tells equal names apart", async () => {
    fake.runnableAgents.length = 0;
    fake.runnableAgents.push(
      {
        id: "g-kaiju",
        scope: "gallery",
        galleryKey: "kaiju",
        default: true,
        slug: "kaiju",
        name: "Kaiju",
        model: null,
      },
      { id: "t-kaiju", scope: "team", slug: "kaiju-team1", name: "Kaiju", model: null },
      { id: "t-ops", scope: "team", slug: "kaiju-ops", name: "Kaiju", model: null },
      { id: "p-kaiju", scope: "personal", slug: "kaiju-mine", name: "Kaiju", model: null },
      { id: "t-solo", scope: "team", slug: "solo", name: "Solo", model: null },
    );
    openApp(fake);
    const radios = within(await group()).getAllByRole("radio") as HTMLInputElement[];
    expect(radios.map((r) => r.closest("label")?.textContent)).toEqual([
      "No agentA plain conversation",
      "KaijuPersonal",
      "KaijuTeamkaiju-team1",
      "KaijuTeamkaiju-ops",
      "SoloTeam",
      "KaijuBuilt-in",
    ]);
    // Screen readers hear the origin with the name, and the slug where the origin is shared.
    expect(within(await group()).getByRole("radio", { name: "Kaiju, Built-in" })).toBeTruthy();
    expect(
      within(await group()).getByRole("radio", { name: "Kaiju, Team, kaiju-ops" }),
    ).toBeTruthy();
    const user = userEvent.setup();
    await user.click(
      within(await group()).getByRole("radio", { name: "Kaiju, Team, kaiju-team1" }),
    );
    expect(
      await screen.findByRole("button", { name: "Chat with: Kaiju (Team, kaiju-team1)" }),
    ).toBeTruthy();
    await user.click(within(await group()).getByRole("radio", { name: "Solo, Team" }));
    expect(await screen.findByRole("button", { name: "Chat with: Solo" })).toBeTruthy();
  });

  it("KOBE-571: groups the agents Personal, Team, Site from the roster, with the Dangerous badge", async () => {
    fake.runnableAgents.length = 0;
    fake.runnableAgents.push(
      { id: "s-lent", scope: "personal", group: "site", name: "Site Lent", model: null },
      { id: "g-kaiju", scope: "gallery", group: "site", name: "Kaiju", model: null },
      {
        id: "t-lent",
        scope: "personal",
        group: "team",
        name: "Team Lent",
        model: null,
        dangerous: true,
      },
      { id: "p-own", scope: "personal", group: "personal", name: "Own", model: null },
      { id: "t-owned", scope: "team", group: "team", name: "Owned", model: null },
    );
    openApp(fake);
    const picker = await group();
    const groups = within(picker).getAllByRole("group");
    expect(
      groups.map((g) => g.getAttribute("aria-labelledby") && g.querySelector("p")?.textContent),
    ).toEqual(["Personal", "Team", "Site"]);
    const names = (g: HTMLElement) =>
      within(g)
        .getAllByRole("radio")
        .map((r) => r.getAttribute("aria-label"));
    expect(names(must(groups[0]))).toEqual(["Own, Personal"]);
    expect(names(must(groups[1]))).toEqual(["Team Lent, Personal, Dangerous", "Owned, Team"]);
    expect(names(must(groups[2]))).toEqual(["Site Lent, Personal", "Kaiju, Built-in"]);
    expect(within(picker).getByText("Dangerous")).toBeTruthy();
    expect(within(picker).queryByText(/Update available/)).toBeNull();
  });

  it("shows each agent's icon next to its name in the list (KOBE-901)", async () => {
    fake.runnableAgents.splice(0, 1, { ...must(fake.runnableAgents[0]), icon: "📒" });
    openApp(fake);
    const ledger = within(await group()).getByRole("radio", { name: /Ledger Bot/ });
    expect(must(ledger.closest("label")).textContent).toContain("📒");
    const mine = within(await group()).getByRole("radio", { name: /My Helper/ });
    expect(must(mine.closest("label")).querySelector("svg")).not.toBeNull();
  });

  it("starts a plain conversation by default", async () => {
    openApp(fake);
    await group();
    await userEvent.setup().type(await composer(), "hello{Enter}");
    await waitFor(() => expect(fake.threads.size).toBe(1));
    expect(must(chatRequests(fake, "POST")[0]).body).not.toHaveProperty("agent_id");
  });

  it("creates the conversation with the chosen agent, then shows no agent icon under the composer (KOBE-941)", async () => {
    openApp(fake);
    const user = userEvent.setup();
    await user.click(within(await group()).getByRole("radio", { name: /Ledger Bot/ }));
    await user.type(await composer(), "reconcile{Enter}");
    await waitFor(() => expect(fake.threads.size).toBe(1));
    expect(chatRequests(fake, "POST")[0]).toMatchObject({
      path: "/v1/threads",
      body: { agent_id: "a-ledger" },
    });
    await waitFor(() => expect(screen.queryByRole("radiogroup")).toBeNull());
    await waitFor(() => expect(screen.queryByRole("button", { name: /^Chat with:/ })).toBeNull());
    expect(queryAgentChip()).toBeNull();
  });

  it("is keyboard operable: focus a radio and press Space", async () => {
    openApp(fake);
    const user = userEvent.setup();
    const mine = within(await group()).getByRole("radio", { name: /My Helper/ });
    mine.focus();
    await user.keyboard(" ");
    expect((mine as HTMLInputElement).checked).toBe(true);
  });

  it("disables the model picker for an agent with a pinned model and sends no model", async () => {
    openApp(fake);
    const user = userEvent.setup();
    const select = await modelSelect();
    await chooseModel(user, select, "kimi");
    await user.click(within(await group()).getByRole("radio", { name: /Pinned Bot/ }));
    const locked = await modelSelect();
    expect(locked.disabled).toBe(true);
    expect(modelValue(locked)).toBe("glm");
    expect(screen.getByText("This agent always uses GLM 5.3.")).toBeTruthy();
    await user.type(await composer(), "go{Enter}");
    await waitFor(() => expect(fake.threads.size).toBe(1));
    const body = must(chatRequests(fake, "POST")[0]).body;
    expect(body).toMatchObject({ agent_id: "a-pinned" });
    expect(body).not.toHaveProperty("model");
  });

  it("keeps the model picker enabled for an agent without a pinned model, and back to No agent", async () => {
    openApp(fake);
    const user = userEvent.setup();
    await user.click(within(await group()).getByRole("radio", { name: /Pinned Bot/ }));
    expect((await modelSelect()).disabled).toBe(true);
    await user.click(within(await group()).getByRole("radio", { name: /No agent/ }));
    expect((await modelSelect()).disabled).toBe(false);
    await user.click(within(await group()).getByRole("radio", { name: /Ledger Bot/ }));
    expect((await modelSelect()).disabled).toBe(false);
  });

  it("reads every page of the list", async () => {
    fake.runnablePageSize = 1;
    openApp(fake);
    expect(await within(await group()).findByRole("radio", { name: /My Helper/ })).toBeTruthy();
    expect(within(await group()).getAllByRole("radio")).toHaveLength(4);
  });

  it("offers nothing when no agent is runnable, and when the list can't be read", async () => {
    fake.runnableAgents.length = 0;
    openApp(fake);
    await composer();
    expect(screen.queryByRole("button", { name: /^Chat with:/ })).toBeNull();
    cleanup();
    fake.runnableAgents.push({ id: "x", scope: "team", name: "X", model: null });
    fake.failNext.set("GET /v1/agents/runnable", new Response("{}", { status: 503 }));
    openApp(fake);
    await composer();
    expect(screen.queryByRole("button", { name: /^Chat with:/ })).toBeNull();
  });

  it("says Archived for an agent no longer listed, with no agent icon under the composer (KOBE-941)", async () => {
    const t = fake.addThread("With agent");
    Object.assign(must(fake.threads.get(t)), {
      agent_id: "gone",
      agent_name: "Retired Bot",
      agent_status: "archived",
      agent_icon: "📊",
    });
    openApp(fake, t);
    expect(await screen.findByText("Archived")).toBeTruthy();
    expect(queryAgentChip()).toBeNull();
    expect(screen.queryByText("📊")).toBeNull();
    expect(screen.queryByRole("radiogroup")).toBeNull();
  });

  it("marks a suspended agent under the composer, and shows nothing for an active one (KOBE-941: no icon)", async () => {
    const t = fake.addThread("Paused");
    Object.assign(must(fake.threads.get(t)), {
      agent_id: "a-ledger",
      agent_name: "Ledger Bot",
      agent_status: "suspended",
    });
    openApp(fake, t);
    expect(await screen.findByText("Suspended")).toBeTruthy();
    expect(queryAgentChip()).toBeNull();
    cleanup();
    must(fake.threads.get(t)).agent_status = "active";
    openApp(fake, t);
    await composer();
    await waitFor(() => expect(screen.queryByRole("button", { name: /^Chat with:/ })).toBeNull());
    expect(screen.queryByText("Suspended")).toBeNull();
    expect(queryAgentChip()).toBeNull();
  });

  it("does not offer the picker in the builder's test pane", async () => {
    const { ChatSession } = await import("../../lib/chat/session");
    const { createChatApi } = await import("../../lib/chat/api");
    const session = new ChatSession({
      teamId: fake.teamId,
      api: createChatApi(fake.teamId, fake.fetch),
      testAgentId: "a-ledger",
    });
    expect(session.testAgentId).toBe("a-ledger");
    expect(session.canChooseAgent).toBe(false);
  });
});
