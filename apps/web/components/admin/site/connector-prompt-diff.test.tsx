// @vitest-environment happy-dom
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { expectNoAxeViolations } from "../../../lib/testing/axe";
import { forbidNativeConfirm, renderSite, stubApi } from "../testing";
import { ConnectorPromptsSection } from "./connector-prompt-review";

/** KOBE-1043: View diff on a changed prompt opens a unified diff against the approved one. */
const SITE = "/v1/site/connectors/c-1/prompts";
const T = "2026-12-01T00:00:00.000Z";
const definition = (name: string, description: string) => ({
  name,
  title: "Summarize a table",
  description,
  arguments: [{ name: "table", description: "The table", required: true }],
});
const PROMPTS = [
  {
    name: "summarize",
    state: "drifted",
    definition: definition("summarize", "Old text"),
    hash: "a".repeat(64),
    proposed: { definition: definition("summarize", "New text"), hash: "b".repeat(64) },
    reviewed_at: T,
    listed_at: T,
  },
  {
    name: "fresh",
    state: "proposed",
    definition: definition("fresh", "Brand new"),
    hash: "c".repeat(64),
    proposed: null,
    reviewed_at: null,
    listed_at: T,
  },
];

beforeEach(forbidNativeConfirm);
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function open(decision: "approve" | "reject" = "approve") {
  const calls = stubApi({
    [`GET ${SITE}`]: [
      [200, { skipped: null, prompts: PROMPTS }],
      [200, { skipped: null, prompts: [] }],
    ],
    [`POST ${SITE}/review`]: [
      200,
      { name: "summarize", state: decision === "approve" ? "approved" : "drifted" },
    ],
  });
  const view = renderSite(<ConnectorPromptsSection connectorId="c-1" connectorName="catalyst" />);
  await screen.findByRole("listitem", { name: "summarize" });
  return { calls, view };
}

describe("View diff on a changed prompt", () => {
  it("is shown on a changed prompt only, not on a new one", async () => {
    await open();
    const changed = screen.getByRole("listitem", { name: "summarize" });
    expect(within(changed).getByRole("button", { name: "View diff summarize" })).toBeTruthy();
    const fresh = screen.getByRole("listitem", { name: "fresh" });
    expect(within(fresh).queryByRole("button", { name: /View diff/ })).toBeNull();
  });

  it("shows the whole definition as a -/+ diff and passes axe", async () => {
    await open();
    await userEvent.click(screen.getByRole("button", { name: "View diff summarize" }));
    const panel = await screen.findByRole("dialog", { name: "Changes to summarize" });
    const text = within(panel).getByLabelText("Source changes of summarize").textContent ?? "";
    expect(text).toContain("- Description: Old text");
    expect(text).toContain("+ Description: New text");
    expect(text).not.toMatch(/[-+] +Title:/);
    await expectNoAxeViolations(panel);
  });

  it.each(["approve", "reject"] as const)(
    "%s from the panel sends the pending hash and closes it",
    async (decision) => {
      const { calls } = await open(decision);
      await userEvent.click(screen.getByRole("button", { name: "View diff summarize" }));
      const panel = await screen.findByRole("dialog", { name: "Changes to summarize" });
      const label = decision === "approve" ? "Approve summarize" : "Reject summarize";
      await userEvent.click(within(panel).getByRole("button", { name: label }));
      await waitFor(() => expect(calls.some((c) => c.method === "POST")).toBe(true));
      const post = calls.find((c) => c.method === "POST");
      expect(JSON.parse(String(post?.body))).toEqual({
        name: "summarize",
        hash: "b".repeat(64),
        decision,
      });
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    },
  );

  it("returns focus to View diff on Close", async () => {
    await open();
    const button = screen.getByRole("button", { name: "View diff summarize" });
    await userEvent.click(button);
    const panel = await screen.findByRole("dialog", { name: "Changes to summarize" });
    await userEvent.click(within(panel).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(button);
  });
});
