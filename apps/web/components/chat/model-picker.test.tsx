// @vitest-environment happy-dom
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeKaiju } from "../../lib/chat/testing/fake-kaiju";
import { must } from "../../lib/testing/must";
import { chatRequests, composer, openApp, streaming } from "./testing";

/**
 * KOBE-44: the conversation's model picker in the composer (D30). Choices come from the team's
 * enabled models; the default is the team default; the choice is saved on the thread and a model
 * the team disabled since shows as unavailable.
 */
let fake: FakeKaiju;

beforeEach(() => {
  sessionStorage.clear();
  fake = new FakeKaiju();
  // The real test install: Ollama Cloud, kimi-k2.7-code the default, glm-5.3 enabled.
  fake.teamModels.push(
    { alias: "kimi", label: "Kimi K2.7 Code", enabled: true, is_default: true },
    { alias: "glm", label: "GLM 5.3", enabled: true, is_default: false },
    { alias: "gpt", label: null, enabled: false, is_default: false },
  );
  vi.stubGlobal("fetch", fake.fetch);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const picker = () =>
  screen.findByRole("combobox", {
    name: "Model for this conversation",
  }) as Promise<HTMLSelectElement>;

/**
 * An open conversation's picker: on the line below the composer once the thread has loaded
 * (KOBE-450), not the new-conversation one in the toolbar shown while the app opens.
 */
const openPicker = async () => {
  const below = await waitFor(() =>
    must(document.querySelector<HTMLElement>('[data-composer-selectors="below"]')),
  );
  return within(below).findByRole("combobox", {
    name: "Model for this conversation",
  }) as Promise<HTMLSelectElement>;
};

const optionNames = (select: HTMLSelectElement) =>
  within(select)
    .getAllByRole("option")
    .map((o) => o.textContent);

describe("model picker", () => {
  it("offers the enabled models only, the team default selected as itself, on the team's header", async () => {
    openApp(fake);
    const select = await picker();
    // KOBE-840 ac-1: no "Team default" entry; the default is simply the selected model.
    expect(optionNames(select)).toEqual(["Kimi K2.7 Code", "GLM 5.3"]);
    expect(select.value).toBe("kimi");
    expect(select.selectedOptions[0]?.textContent).toBe("Kimi K2.7 Code");
    expect(document.body.textContent).not.toMatch(/Team default/);
    const read = fake.requests.find((r) => r.path === "/v1/team/models");
    expect(read?.team).toBe(fake.teamId);
  });

  it("a new conversation is created with the chosen model", async () => {
    openApp(fake);
    const user = userEvent.setup();
    await user.selectOptions(await picker(), "glm");
    await user.type(await composer(), "Summarise the report{Enter}");
    await waitFor(() => expect(fake.threads.size).toBe(1));
    // Untitled: the server titles it after the first answer (KOBE-219).
    expect(chatRequests(fake, "POST")[0]).toMatchObject({
      path: "/v1/threads",
      body: { model: "glm" },
    });
    expect(chatRequests(fake, "POST")[0]?.body).not.toHaveProperty("title");
    const [thread] = [...fake.threads.values()];
    expect(thread?.model).toBe("glm");
    await waitFor(async () => expect((await picker()).value).toBe("glm"));
  });

  it("changes an open conversation's model on the thread, and back to the team default", async () => {
    const t = fake.addThread("Budget");
    openApp(fake, t);
    const user = userEvent.setup();
    await user.selectOptions(await openPicker(), "glm");
    await waitFor(() => expect(fake.threads.get(t)?.model).toBe("glm"));
    expect(chatRequests(fake, "PATCH").at(-1)).toMatchObject({
      path: `/v1/threads/${t}`,
      body: { model: "glm" },
      team: fake.teamId,
    });
    // The default's own entry follows the team default again (KOBE-840).
    await user.selectOptions(await openPicker(), "kimi");
    await waitFor(() => expect(fake.threads.get(t)?.model).toBeNull());
    expect(chatRequests(fake, "PATCH").at(-1)?.body).toEqual({ model: null });
  });

  it("shows a model the team disabled as unavailable, with the way out", async () => {
    const t = fake.addThread("Old choice");
    must(fake.threads.get(t)).model = "gpt";
    openApp(fake, t);
    const select = await openPicker();
    await waitFor(() => expect(select.value).toBe("gpt"));
    expect(optionNames(select)).toContain("gpt (unavailable)");
    expect(select.getAttribute("aria-invalid")).toBe("true");
    expect((await screen.findByRole("alert")).textContent).toMatch(
      /gpt isn't enabled for your team any more.*Pick another model/,
    );
    await userEvent.setup().selectOptions(select, "glm");
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(fake.threads.get(t)?.model).toBe("glm");
  });

  it("re-reads the team's models when a run fails because its model was disabled", async () => {
    const t = fake.addThread("Chosen");
    must(fake.threads.get(t)).model = "glm";
    openApp(fake, t);
    const user = userEvent.setup();
    await waitFor(async () => expect((await picker()).value).toBe("glm"));
    // A team admin disables glm meanwhile; the next message fails with the server's error.
    must(fake.teamModels[1]).enabled = false;
    await user.type(await composer(), "hello{Enter}");
    const run = await waitFor(() => must(fake.activeRun(t)));
    await streaming(fake, run.run_id);
    fake.agent.fail(
      run.run_id,
      "agent_model_not_enabled",
      "The model chosen for this conversation (glm) isn't enabled for your team any more.",
    );
    expect(
      await screen.findByText(/isn't enabled for your team any more/, {
        selector: "p[role=alert]",
      }),
    ).toBeTruthy();
    expect(optionNames(await picker())).toContain("GLM 5.3 (unavailable)");
  });

  it("refuses a model the server says isn't enabled and keeps the thread's choice", async () => {
    const t = fake.addThread("Race");
    openApp(fake, t);
    const user = userEvent.setup();
    const select = await openPicker();
    must(fake.teamModels[1]).enabled = false; // disabled after the list was read
    await user.selectOptions(select, "glm");
    expect(await screen.findByText(/That model isn't enabled for your team/)).toBeTruthy();
    expect(fake.threads.get(t)?.model).toBeNull();
  });

  it("is locked to the agent's pinned model, which wins over the conversation's choice", async () => {
    const t = fake.addThread("Pinned");
    const thread = must(fake.threads.get(t));
    thread.model = "glm";
    thread.agent_model = "kimi";
    openApp(fake, t);
    const select = await openPicker();
    await waitFor(() => expect(select.value).toBe("kimi"));
    expect(select.disabled).toBe(true);
    expect(optionNames(select)).toEqual(["Kimi K2.7 Code"]);
    expect(screen.getByText("This agent always uses Kimi K2.7 Code.")).toBeTruthy();
    expect(chatRequests(fake, "PATCH")).toHaveLength(0);
  });

  it("a team default that isn't enabled keeps a plain 'Default model' entry (KOBE-840)", async () => {
    must(fake.teamModels[0]).enabled = false;
    openApp(fake);
    const select = await picker();
    expect(optionNames(select)).toEqual(["Default model", "GLM 5.3"]);
    expect(select.value).toBe("");
  });

  it("stays out of the way when the team's models can't be read", async () => {
    fake.teamModels.length = 0; // the fake answers 404
    openApp(fake);
    await composer();
    expect(screen.queryByRole("combobox", { name: "Model for this conversation" })).toBeNull();
  });
});

const RUN_USAGE = {
  models: ["ollama/glm"],
  calls: 1,
  input_tokens: 10,
  output_tokens: 2000,
  cache_read_tokens: 0,
  cache_write_tokens: 0,
  cost_usd: 0,
  unpriced_calls: 0,
  estimated_calls: 0,
};

describe("thinking level per conversation (KOBE-260, pills since KOBE-556)", () => {
  const thinkingPicker = () =>
    screen.findByRole("group", { name: "Thinking level for this conversation" });
  const pill = async (name: string) => within(await thinkingPicker()).getByRole("button", { name });
  const pressed = async () =>
    within(await thinkingPicker())
      .getAllByRole("button")
      .filter((b) => b.getAttribute("aria-pressed") === "true")
      .map((b) => b.textContent);
  beforeEach(() => {
    // glm lets members choose up to medium in this team; kimi (the default) has no control.
    Object.assign(must(fake.teamModels[1]), {
      thinking_in_team: { default: "low", levels: ["off", "low", "medium"] },
    });
  });

  it("is offered only for a model that allows a choice", async () => {
    const t = fake.addThread("Budget");
    openApp(fake, t);
    // The open thread's picker, not the new conversation's shown while the app opens (KOBE-822:
    // since assistant-ui 0.15.37 that one can still be on screen here).
    const select = await openPicker();
    expect(
      screen.queryByRole("group", { name: "Thinking level for this conversation" }),
    ).toBeNull();
    await userEvent.setup().selectOptions(select, "glm");
    const pills = within(await thinkingPicker()).getAllByRole("button");
    expect(pills.map((b) => b.textContent)).toEqual(["Off", "Low", "Medium"]);
    expect(await pressed()).toEqual(["Low"]);
    expect((await pill("Low")).title).toBe("Model's default");
    expect(
      within(await thinkingPicker()).getByRole("button", {
        name: "Low",
        description: "Model's default",
      }),
    ).toBeTruthy();
  });

  it("is saved on the thread, and back to the model's default", async () => {
    const t = fake.addThread("Think");
    must(fake.threads.get(t)).model = "glm";
    openApp(fake, t);
    const user = userEvent.setup();
    await user.click(await pill("Off"));
    await waitFor(() => expect(fake.threads.get(t)?.thinking_level).toBe("off"));
    expect(chatRequests(fake, "PATCH").at(-1)).toMatchObject({
      path: `/v1/threads/${t}`,
      body: { thinking_level: "off" },
      team: fake.teamId,
    });
    await waitFor(async () => expect(await pressed()).toEqual(["Off"]));
    await user.click(await pill("Low"));
    await waitFor(() => expect(fake.threads.get(t)?.thinking_level).toBeNull());
  });

  it("a new conversation is created with the chosen level", async () => {
    openApp(fake);
    const user = userEvent.setup();
    await user.selectOptions(await picker(), "glm");
    await user.click(await pill("Medium"));
    await user.type(await composer(), "Think hard{Enter}");
    await waitFor(() => expect(fake.threads.size).toBe(1));
    expect(chatRequests(fake, "POST")[0]).toMatchObject({
      path: "/v1/threads",
      body: { model: "glm", thinking_level: "medium" },
    });
  });

  it("KOBE-574: no reasoning bar or readout in the composer, even with the latest run's spend known", async () => {
    Object.assign(must(fake.teamModels[1]), {
      thinking_in_team: {
        control: "reasoning_effort",
        default: "low",
        levels: ["off", "low", "medium"],
      },
    });
    const t = fake.addThread("Spent");
    Object.assign(must(fake.threads.get(t)), { model: "glm", thinking_level: "low" });
    fake.threadUsage.set(t, [
      {
        ...RUN_USAGE,
        run_id: "r-new",
        thinking_level: "medium",
        reasoning_tokens: 1500,
        reasoning_estimated: true,
      },
      {
        ...RUN_USAGE,
        run_id: "r-old",
        thinking_level: "low",
        reasoning_tokens: 100,
        reasoning_estimated: false,
      },
    ]);
    fake.threadLatestCall.set(t, {
      run_id: "r-new",
      at: "2026-11-07T10:00:00Z",
      model: "ollama/glm",
      input_tokens: 10,
      cache_read_tokens: 0,
      cache_write_tokens: 0,
    });
    openApp(fake, t);
    await waitFor(async () => expect(await pressed()).toEqual(["Low"]));
    expect(within(await thinkingPicker()).queryByRole("progressbar")).toBeNull();
    expect((await thinkingPicker()).textContent).not.toMatch(/1\.5k|8k/);
  });

  it("shows a level the team has since lowered as what runs get", async () => {
    const t = fake.addThread("Lowered");
    Object.assign(must(fake.threads.get(t)), { model: "glm", thinking_level: "high" });
    openApp(fake, t);
    await waitFor(async () => expect(await pressed()).toEqual(["Medium"]));
  });
});
