// @vitest-environment happy-dom
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { expectNoAxeViolations } from "../../../lib/testing/axe";
import { forbidNativeConfirm, renderSite, stubApi } from "../testing";
import { useMutation } from "../use-resource";
import { awaitingText } from "./connector-table";
import { ConnectorResourcesSection, ResourceTemplatesReviewSection } from "./connector-resources";

/**
 * KOBE-1122 (RS-4; spec connector-resources §4.1): the Site switch and what the last check saw
 * in a connector's details (CR-1), and its resource templates in Review, new or changed ones
 * approved or turned off by hash, View diff on a changed approval (CR-2, KOBE-1042 SourceDiff).
 */
const URL = "/v1/site/connectors/c-1/resources";
const REVIEW = "/v1/site/connectors/c-1/resource-templates/review";
const T = "2026-12-20T00:00:00.000Z";
const def = (uri: string, description: string) => ({
  uriTemplate: uri,
  name: uri.split("/")[2] ?? uri,
  description,
});
const text = (uri: string, description: string) =>
  `uriTemplate: ${uri}\nname: ${uri.split("/")[2] ?? uri}\ndescription:\n${description}`;

const TEMPLATES = [
  {
    id: "t-changed",
    uri_template: "db://tables/{table}",
    state: "disabled",
    definition: def("db://tables/{table}", "One table"),
    definition_text: text("db://tables/{table}", "One table"),
    hash: "a".repeat(64),
    proposed: {
      definition: def("db://tables/{table}", "Now different"),
      definition_text: text("db://tables/{table}", "Now different"),
      hash: "b".repeat(64),
    },
    approved_at: T,
    listed_at: T,
  },
  {
    id: "t-new",
    uri_template: "db://views/{view}",
    state: "pending",
    definition: def("db://views/{view}", "A view"),
    definition_text: text("db://views/{view}", "A view"),
    hash: "c".repeat(64),
    proposed: null,
    approved_at: null,
    listed_at: T,
  },
  {
    id: "t-ok",
    uri_template: "db://schemas/{schema}",
    state: "approved",
    definition: def("db://schemas/{schema}", "A schema"),
    definition_text: text("db://schemas/{schema}", "A schema"),
    hash: "d".repeat(64),
    proposed: null,
    approved_at: T,
    listed_at: T,
  },
];

const body = (over: Record<string, unknown> = {}) => ({
  enabled: false,
  listed: 37,
  skipped: null,
  templates: TEMPLATES,
  ...over,
});

beforeEach(forbidNativeConfirm);
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Resources in a connector's details (CR-1)", () => {
  it("shows what the last check saw and the switch, off by default", async () => {
    stubApi({ [`GET ${URL}`]: [200, body()] });
    renderSite(<ConnectorResourcesSection connectorId="c-1" connectorName="catalyst" />);
    const section = await screen.findByRole("region", { name: "Resources of catalyst" });
    await within(section).findByText("Offers resources (37 listed, 3 templates)");
    expect(within(section).getByText("3, 2 awaiting review")).toBeTruthy();
    const toggle = within(section).getByRole("switch", { name: "Let agents read its resources" });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    await expectNoAxeViolations(section);
  });

  it("says when the server has no resources, or was not checked", async () => {
    stubApi({ [`GET ${URL}`]: [200, body({ listed: 0, templates: [] })] });
    renderSite(<ConnectorResourcesSection connectorId="c-1" connectorName="catalyst" />);
    expect(await screen.findByText("No resources")).toBeTruthy();
    cleanup();
    stubApi({
      [`GET ${URL}`]: [200, body({ listed: null, templates: [], skipped: "auth_required" })],
    });
    renderSite(<ConnectorResourcesSection connectorId="c-1" connectorName="catalyst" />);
    expect(await screen.findByText("Not checked yet")).toBeTruthy();
    expect(screen.getByText(/asked for credentials/)).toBeTruthy();
  });

  it("turns the switch on and says so", async () => {
    const calls = stubApi({
      [`GET ${URL}`]: [
        [200, body()],
        [200, body({ enabled: true })],
      ],
      [`PUT ${URL}`]: [200, { enabled: true }],
    });
    renderSite(<ConnectorResourcesSection connectorId="c-1" connectorName="catalyst" />);
    await userEvent.click(
      await screen.findByRole("switch", { name: "Let agents read its resources" }),
    );
    await waitFor(() => expect(calls.some((c) => c.method === "PUT")).toBe(true));
    const put = calls.find((c) => c.method === "PUT");
    expect(JSON.parse(String(put?.body))).toEqual({ enabled: true });
    expect(await screen.findByText(/Agents can now read the resources of catalyst/)).toBeTruthy();
    await waitFor(() =>
      expect(
        screen
          .getByRole("switch", { name: "Let agents read its resources" })
          .getAttribute("aria-checked"),
      ).toBe("true"),
    );
  });
});

function Review() {
  const mutation = useMutation();
  return (
    <>
      <ResourceTemplatesReviewSection connectorId="c-1" mutation={mutation} onChanged={() => {}} />
      {mutation.error ? <p role="alert">{mutation.error.message}</p> : null}
      {mutation.notice ? <p role="status">{mutation.notice}</p> : null}
    </>
  );
}

describe("Resource templates in Review (CR-2)", () => {
  it("lists waiting templates first with their state; approved ones have no Approve", async () => {
    stubApi({ [`GET ${URL}`]: [200, body()] });
    renderSite(<Review />);
    const section = await screen.findByRole("region", { name: "Resource templates" });
    const cards = await within(section).findAllByRole("article");
    expect(cards.map((c) => c.getAttribute("aria-label"))).toEqual([
      "db://tables/{table}",
      "db://views/{view}",
      "db://schemas/{schema}",
    ]);
    const [changed, fresh, approved] = cards.map((c) => within(c));
    expect(changed?.getByText("Changed, awaiting review")).toBeTruthy();
    expect(fresh?.getByText("New, awaiting review")).toBeTruthy();
    expect(approved?.getByText("Approved")).toBeTruthy();
    expect(approved?.queryByRole("button", { name: /^Approve/ })).toBeNull();
    expect(fresh?.queryByRole("button", { name: /View diff/ })).toBeNull();
    await expectNoAxeViolations(section);
  });

  it("approves a new template by the hash shown", async () => {
    const calls = stubApi({
      [`GET ${URL}`]: [200, body()],
      [`POST ${REVIEW}`]: [200, { template_id: "t-new", state: "approved" }],
    });
    renderSite(<Review />);
    await userEvent.click(await screen.findByRole("button", { name: "Approve db://views/{view}" }));
    await waitFor(() => expect(calls.some((c) => c.method === "POST")).toBe(true));
    expect(JSON.parse(String(calls.find((c) => c.method === "POST")?.body))).toEqual({
      template_id: "t-new",
      hash: "c".repeat(64),
      decision: "approve",
    });
    expect(await screen.findByText("Approved db://views/{view}.")).toBeTruthy();
  });

  it("turns an approved template off", async () => {
    const calls = stubApi({
      [`GET ${URL}`]: [200, body()],
      [`POST ${REVIEW}`]: [200, { template_id: "t-ok", state: "disabled" }],
    });
    renderSite(<Review />);
    await userEvent.click(
      await screen.findByRole("button", { name: "Turn off db://schemas/{schema}" }),
    );
    await waitFor(() => expect(calls.some((c) => c.method === "POST")).toBe(true));
    expect(JSON.parse(String(calls.find((c) => c.method === "POST")?.body))).toMatchObject({
      template_id: "t-ok",
      hash: "d".repeat(64),
      decision: "disable",
    });
  });

  it("View diff shows the approved and the changed definition, approves the proposal", async () => {
    const calls = stubApi({
      [`GET ${URL}`]: [200, body()],
      [`POST ${REVIEW}`]: [200, { template_id: "t-changed", state: "approved" }],
    });
    renderSite(<Review />);
    const button = await screen.findByRole("button", { name: "View diff db://tables/{table}" });
    await userEvent.click(button);
    const panel = await screen.findByRole("dialog", { name: "Changes to db://tables/{table}" });
    const diff =
      within(panel).getByLabelText("Source changes of db://tables/{table}").textContent ?? "";
    expect(diff).toContain("- One table");
    expect(diff).toContain("+ Now different");
    await expectNoAxeViolations(panel);
    await userEvent.click(
      within(panel).getByRole("button", { name: "Approve db://tables/{table}" }),
    );
    await waitFor(() => expect(calls.some((c) => c.method === "POST")).toBe(true));
    expect(JSON.parse(String(calls.find((c) => c.method === "POST")?.body))).toMatchObject({
      template_id: "t-changed",
      hash: "b".repeat(64),
      decision: "approve",
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("shows the server's message when the template changed again", async () => {
    stubApi({
      [`GET ${URL}`]: [200, body()],
      [`POST ${REVIEW}`]: [
        409,
        { code: "stale", message: "That template changed again since you reviewed it." },
      ],
    });
    renderSite(<Review />);
    await userEvent.click(await screen.findByRole("button", { name: "Approve db://views/{view}" }));
    expect((await screen.findByRole("alert")).textContent).toContain("changed again");
  });

  it("shows nothing when the connector has no resource templates", async () => {
    stubApi({ [`GET ${URL}`]: [200, body({ templates: [] })] });
    const { container } = renderSite(<Review />);
    await waitFor(() => expect(container.textContent).toBe(""));
  });
});

describe("the registry row", () => {
  it("names resource templates in what awaits approval", () => {
    const c = { driftedCount: 0, resourceTemplatesWaitingCount: 2 } as never;
    expect(awaitingText(c)).toBe("2 resource templates awaiting approval");
    const both = { driftedCount: 1, resourceTemplatesWaitingCount: 1 } as never;
    expect(awaitingText(both)).toBe("1 tool and 1 resource template awaiting approval");
  });
});
