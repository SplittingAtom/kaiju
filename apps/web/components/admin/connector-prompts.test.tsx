// @vitest-environment happy-dom
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { expectNoAxeViolations } from "../../lib/testing/axe";
import { ConnectorPromptsSection } from "./site/connector-prompt-review";
import { TeamConnectorsPage } from "./team/connectors-page";
import { forbidNativeConfirm, renderSite, renderTeam, stubApi } from "./testing";

/** KOBE-988: connector prompts, the Site admin's review and the Workspace admin's choice. */
const SITE = "/v1/site/connectors/c-1/prompts";
const definition = (description: string) => ({
  name: "summarize",
  title: "Summarize a table",
  description,
  arguments: [{ name: "table", description: "The table", required: true }],
});

beforeEach(forbidNativeConfirm);
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Site review of connector prompts", () => {
  it("approves a changed prompt by the hash of the live definition", async () => {
    const calls = stubApi({
      [`GET ${SITE}`]: [
        [
          200,
          {
            skipped: null,
            prompts: [
              {
                name: "summarize",
                state: "drifted",
                definition: definition("Old"),
                hash: "a".repeat(64),
                proposed: { definition: definition("New text"), hash: "b".repeat(64) },
                reviewed_at: "2026-12-01T00:00:00.000Z",
                listed_at: "2026-12-19T00:00:00.000Z",
              },
            ],
          },
        ],
        [200, { skipped: null, prompts: [] }],
      ],
      [`POST ${SITE}/review`]: [200, { name: "summarize", state: "approved" }],
    });
    const { container } = renderSite(
      <ConnectorPromptsSection connectorId="c-1" connectorName="catalyst" />,
    );
    const row = await screen.findByRole("listitem", { name: "summarize" });
    expect(within(row).getByText("Changed, awaiting review")).toBeTruthy();
    expect(within(row).getByText("New text")).toBeTruthy();
    await expectNoAxeViolations(container);
    await userEvent.setup().click(within(row).getByRole("button", { name: "Approve summarize" }));
    await screen.findByText("This connector lists no prompts.");
    const post = calls.find((c) => c.method === "POST");
    expect(JSON.parse(String(post?.body))).toEqual({
      name: "summarize",
      hash: "b".repeat(64),
      decision: "approve",
    });
  });
});

describe("Workspace choice of connector prompts", () => {
  it("offers approved prompts of an enabled connector, off until ticked and saved", async () => {
    const calls = stubApi({
      "GET /v1/team/connectors": [
        200,
        {
          connectors: [
            {
              id: "c-1",
              name: "catalyst",
              auth_kind: "none",
              status: "active",
              icon_url: null,
              enabled: true,
              exposure: "all",
              enabled_tools: [],
              tools: [],
            },
          ],
        },
      ],
      "GET /v1/connector-prompts": [
        200,
        {
          prompts: [
            {
              connector_id: "c-1",
              connector_name: "catalyst",
              name: "summarize",
              title: "Summarize a table",
              description: "Writes a summary request.",
              arguments: [],
              enabled: false,
            },
          ],
        },
      ],
      "PUT /v1/connector-prompts/c-1": [200, { enabled: ["summarize"] }],
    });
    renderTeam(<TeamConnectorsPage />);
    const form = await screen.findByRole("form", { name: "Prompts of catalyst" });
    const box = within(form).getByRole("checkbox", {
      name: "/catalyst-summarize: Summarize a table",
    }) as HTMLInputElement;
    expect(box.checked).toBe(false);
    await expectNoAxeViolations(form);
    const user = userEvent.setup();
    await user.click(box);
    await user.click(within(form).getByRole("button", { name: "Save prompts of catalyst" }));
    await waitFor(() => expect(calls.some((c) => c.method === "PUT")).toBe(true));
    const put = calls.find((c) => c.method === "PUT");
    expect(JSON.parse(String(put?.body))).toEqual({ enabled: ["summarize"] });
    expect(put?.headers.get("x-kaiju-team")).toBe("t-1");
  });
});
