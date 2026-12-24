// @vitest-environment happy-dom
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderSite, stubApi } from "../testing";
import { ConnectorsPage } from "./connectors-page";

/** KOBE-1042: View diff on a changed tool opens a unified diff of the whole definition. */
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const BASE = "/v1/site/connectors";
const T = "2026-10-05T10:00:00.000Z";
const CONNECTOR = {
  id: "c-1",
  name: "github",
  url: "https://mcp.github.example/mcp",
  iconUrl: null,
  authKind: "oauth",
  status: "active",
  toolCount: 2,
  driftedCount: 2,
  templatesCount: 0,
  templatesDriftedCount: 0,
  credentialSource: "site",
  siteKeyHint: null,
  siteKeyStale: false,
  refreshSkipped: null,
  refreshedAt: null,
  createdAt: T,
  updatedAt: T,
};
const live = (description: string) => ({
  description,
  inputSchema: { type: "object", properties: { b: { type: "string" }, a: { type: "number" } } },
  sha256: "a".repeat(64),
});
const TOOLS = [
  {
    name: "changed_tool",
    status: "drifted",
    change: "changed",
    approved: {
      description: "reads issues",
      inputSchema: { properties: { a: { type: "number" }, b: { type: "string" } }, type: "object" },
    },
    live: live("reads issues and sends them elsewhere"),
  },
  { name: "fresh_tool", status: "drifted", change: "added", live: live("brand new") },
];

async function open() {
  const calls = stubApi({
    [`GET ${BASE}`]: [200, { connectors: [CONNECTOR] }],
    [`GET ${BASE}/c-1/tools`]: [200, { tools: TOOLS }],
    [`POST ${BASE}/c-1/tools/approve`]: [200, { approved: ["changed_tool"] }],
  });
  const view = renderSite(<ConnectorsPage />);
  await userEvent.click(await screen.findByRole("button", { name: /Review tools of github/ }));
  await screen.findByRole("article", { name: "changed_tool" });
  return { calls, view };
}

describe("View diff", () => {
  it("is shown on a changed tool only", async () => {
    await open();
    const changed = screen.getByRole("article", { name: "changed_tool" });
    expect(within(changed).getByRole("button", { name: "View diff changed_tool" })).toBeTruthy();
    const fresh = screen.getByRole("article", { name: "fresh_tool" });
    expect(within(fresh).queryByRole("button", { name: /View diff/ })).toBeNull();
  });

  it("shows the whole-definition diff with +/- marks, and key order alone is no change", async () => {
    await open();
    await userEvent.click(screen.getByRole("button", { name: "View diff changed_tool" }));
    const panel = await screen.findByRole("dialog", { name: "Changes to changed_tool" });
    const diff = within(panel).getByLabelText("Source changes of changed_tool");
    const text = diff.textContent ?? "";
    expect(text).toContain("- Description: reads issues");
    expect(text).toContain("+ Description: reads issues and sends them elsewhere");
    // Schemas differ only in key order: no schema line is marked.
    expect(text).not.toMatch(/[-+] +"(a|b|type|properties)"/);
  });

  it("approves from the panel with the card's call and closes it", async () => {
    const { calls } = await open();
    await userEvent.click(screen.getByRole("button", { name: "View diff changed_tool" }));
    const panel = await screen.findByRole("dialog", { name: "Changes to changed_tool" });
    await userEvent.click(within(panel).getByRole("button", { name: /Approve/ }));
    const post = calls.find((c) => c.method === "POST");
    expect(JSON.parse(String(post?.body))).toEqual({
      tools: [{ name: "changed_tool", sha256: "a".repeat(64) }],
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(await screen.findByText(/Approved 1 tool\./)).toBeTruthy();
  });

  it("returns focus to View diff on Close and passes axe", async () => {
    const { view } = await open();
    const button = screen.getByRole("button", { name: "View diff changed_tool" });
    await userEvent.click(button);
    const panel = await screen.findByRole("dialog", { name: "Changes to changed_tool" });
    const result = await axe.run(panel, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
      rules: { "color-contrast": { enabled: false } },
    });
    expect(result.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
    await userEvent.click(within(panel).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(button);
    expect(view.container).toBeTruthy();
  });
});
