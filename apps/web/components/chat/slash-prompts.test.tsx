// @vitest-environment happy-dom
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeKaiju } from "../../lib/chat/testing/fake-kaiju";
import { expectNoAxeViolations } from "../../lib/testing/axe";
import { chatRequests, composer, openApp } from "./testing";

/**
 * KOBE-988 (MCP-6): the Workspace's enabled connector prompts are offered in the `/` menu as
 * `/<connector>-<prompt>`; a pick opens the prompt's form (fields with the connector's
 * suggestions), and Insert puts the server-fetched text in the composer: shown before sending,
 * never sent by itself.
 */
let fake: FakeKaiju;
const WAIT = { timeout: 10_000 };
const CONNECTOR = "0d0d0d0d-0000-4000-8000-000000000001";

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  fake = new FakeKaiju();
  fake.teamModels.push({ alias: "kimi", label: "Kimi K2.7 Code", enabled: true, is_default: true });
  fake.connectorPrompts.push(
    {
      connector_id: CONNECTOR,
      connector_name: "catalyst",
      name: "summarize",
      title: "Summarize a table",
      description: "Writes a summary request for one table.",
      arguments: [
        { name: "table", title: "Table", description: "The table to summarize", required: true },
        { name: "style", title: null, description: null, required: false },
      ],
      enabled: true,
    },
    {
      connector_id: CONNECTOR,
      connector_name: "catalyst",
      name: "hidden",
      title: null,
      description: null,
      arguments: [],
      enabled: false,
    },
  );
  fake.promptTexts.set("summarize", "Please summarize the sales table in a short style.");
  fake.promptSuggestions = ["sales", "salaries", "orders"];
  vi.stubGlobal("fetch", fake.fetch);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const messagePosts = () => chatRequests(fake, "POST").filter((r) => r.path.endsWith("/messages"));

async function opened() {
  const t = fake.addThread("Report");
  fake.addEntry(t, null, { role: "user", content: "Hello" });
  openApp(fake, t);
  await screen.findByText("Hello");
  return composer();
}

describe("connector prompts in the / menu (KOBE-988)", { timeout: 30_000 }, () => {
  it("lists enabled prompts only, with their connector", async () => {
    const input = await opened();
    const user = userEvent.setup();
    await user.type(input, "/catalyst");
    const list = await screen.findByRole("listbox", { name: "Actions" }, WAIT);
    const names = await waitFor(() => {
      const found = within(list)
        .getAllByRole("option")
        .map((o) => o.getAttribute("aria-label"));
      expect(found.length).toBeGreaterThan(0);
      return found;
    }, WAIT);
    expect(names).toEqual(["/catalyst-summarize, Summarize a table (from catalyst), opens a form"]);
  });

  it("opens the form, suggests values, inserts the text without sending it, and passes axe", async () => {
    const input = await opened();
    const user = userEvent.setup();
    await user.type(input, "/catalyst-sum");
    const option = await screen.findByRole("option", { name: /^\/catalyst-summarize/ }, WAIT);
    expect(option).toBeTruthy();
    await user.keyboard("{Enter}");
    const dialog = await screen.findByRole("dialog", { name: "Summarize a table" }, WAIT);
    expect(input.value).toBe("");
    await expectNoAxeViolations(dialog);

    const table = within(dialog).getByRole("combobox", { name: "Table (required)" });
    expect(table.getAttribute("aria-describedby")).toBeTruthy();
    await user.type(table, "sa");
    await waitFor(() => {
      const options = [
        ...dialog.querySelectorAll('[data-kaiju-prompt-suggestions="table"] option'),
      ];
      expect(options.map((o) => o.getAttribute("value"))).toEqual(["sales", "salaries"]);
    }, WAIT);
    await user.clear(table);
    await user.type(table, "sales");
    await user.click(within(dialog).getByRole("button", { name: "Insert into message" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull(), WAIT);
    await waitFor(
      () => expect(input.value).toBe("Please summarize the sales table in a short style."),
      WAIT,
    );
    const expand = fake.requests.find((r) => r.method === "POST" && r.path.endsWith("/expand"));
    expect(expand?.body).toEqual({ name: "summarize", arguments: { table: "sales" } });
    // Shown, not sent: the member sends it themself.
    expect(messagePosts()).toEqual([]);
  });

  it("keeps the form open with the server's reason when the prompt cannot be inserted", async () => {
    fake.connectorPrompts.splice(0, 1, {
      ...(fake.connectorPrompts[0] as Record<string, unknown>),
      enabled: true,
      name: "gone",
    } as never);
    const input = await opened();
    const user = userEvent.setup();
    await user.type(input, "/catalyst-gone");
    await screen.findByRole("option", { name: /^\/catalyst-gone/ }, WAIT);
    await user.keyboard("{Enter}");
    const dialog = await screen.findByRole("dialog", {}, WAIT);
    fake.connectorPrompts.length = 0;
    await user.type(within(dialog).getByRole("combobox", { name: "Table (required)" }), "x");
    await user.click(within(dialog).getByRole("button", { name: "Insert into message" }));
    expect((await within(dialog).findByRole("alert", {}, WAIT)).textContent).toBe(
      "That prompt is not offered here.",
    );
    expect(input.value).toBe("");
    expect(messagePosts()).toEqual([]);
  });
});
