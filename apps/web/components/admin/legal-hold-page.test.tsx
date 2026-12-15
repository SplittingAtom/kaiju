// @vitest-environment happy-dom
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { must } from "../../lib/testing/must";
import { LegalHoldPage } from "./site/legal-hold-page";
import { SettingsPage } from "./site/settings-page";
import { forbidNativeConfirm, answerConfirm, ME, renderSite, stubApi } from "./testing";

const TEAMS = { teams: [{ id: "t-1", slug: "fin", name: "Finance" }] };
const ROSTER = {
  members: [{ userId: "u-bob", name: "Bob", email: "b@x.io", role: "member", joined_at: "" }],
};
const NO_ACTIONS = {
  approve: false,
  deny: false,
  withdraw: false,
  requestRelease: false,
  approveRelease: false,
  denyRelease: false,
  withdrawRelease: false,
};

const hold = (over: Record<string, unknown> = {}) => ({
  id: "h-1",
  team: { id: "t-1", slug: "fin", name: "Finance" },
  scope: "team",
  subject: null,
  reason: "Litigation matter 7",
  status: "pending",
  requestedBy: { id: "u-ivy", name: "Ivy", email: "i@x.io" },
  requestedAt: "2026-10-02T10:00:00Z",
  approvedBy: null,
  approvedAt: null,
  selfApproved: false,
  closedBy: null,
  closedAt: null,
  release: null,
  releasedBy: null,
  releasedAt: null,
  releaseSelfApproved: false,
  actions: { ...NO_ACTIONS, approve: true, deny: true },
  ...over,
});

const ACTIVE = hold({
  id: "h-2",
  scope: "user",
  subject: { id: "u-bob", name: "Bob", email: "b@x.io" },
  status: "active",
  approvedBy: { id: ME.id, name: ME.name, email: ME.email },
  approvedAt: "2026-10-02T11:00:00Z",
  selfApproved: true,
  actions: { ...NO_ACTIONS, requestRelease: true },
});

const RELEASING = hold({
  id: "h-3",
  status: "active",
  approvedBy: { id: "u-olive", name: "Olive", email: "o@x.io" },
  approvedAt: "2026-10-02T11:00:00Z",
  release: {
    requestedBy: { id: "u-ivy", name: "Ivy", email: "i@x.io" },
    requestedAt: "2026-10-03T09:00:00Z",
    reason: "Matter settled",
  },
  actions: { ...NO_ACTIONS, approveRelease: true, denyRelease: true },
});

// The console asks in its own dialog (useConfirm); the native one must never be used.
beforeEach(forbidNativeConfirm);
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("site legal hold page", () => {
  it("requests a hold on one user's data with a reason", async () => {
    const calls = stubApi({
      "GET /v1/site/legal-hold": [200, { holds: [], selfApprovalAllowed: false }],
      "GET /v1/site/teams": [200, TEAMS],
      "GET /v1/site/teams/t-1/members": [200, ROSTER],
      "POST /v1/site/legal-hold": [201, { hold: hold({ scope: "user" }) }],
    });
    renderSite(<LegalHoldPage />);
    // LP-3: the empty list offers its own labelled button beside the heading's +.
    await screen.findByText("No legal holds yet.");
    expect(screen.getByRole("heading", { name: "Holds and requests (0)" })).toBeTruthy();
    const buttons = screen.getAllByRole("button", { name: "Request a hold" });
    expect(buttons).toHaveLength(2);
    const add = must(buttons[0]);
    await userEvent.click(add);
    const panel = await screen.findByRole("dialog", { name: "Request a hold" });
    const form = within(panel).getByRole("form", { name: "Request a legal hold" });
    await userEvent.selectOptions(within(form).getByLabelText("Team"), "t-1");
    await userEvent.click(within(form).getByLabelText("One user's data in this team"));
    await screen.findByRole("option", { name: /Bob/ });
    await userEvent.selectOptions(within(form).getByLabelText("User"), "u-bob");
    await userEvent.type(within(form).getByLabelText("Reason"), "Litigation matter 7");
    await userEvent.click(within(form).getByRole("button", { name: "Request hold" }));
    await screen.findByText(/A second site admin must place it/);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(add);
    const post = must(calls.find((c) => c.method === "POST"));
    expect(JSON.parse(String(post.body))).toEqual({
      teamId: "t-1",
      userId: "u-bob",
      reason: "Litigation matter 7",
    });
  });

  it("places a pending hold and shows self-approval flagged", async () => {
    const calls = stubApi({
      "GET /v1/site/legal-hold": [200, { holds: [hold(), ACTIVE], selfApprovalAllowed: false }],
      "GET /v1/site/teams": [200, TEAMS],
      "POST /v1/site/legal-hold/h-1/approve": [200, { hold: hold({ status: "active" }) }],
    });
    renderSite(<LegalHoldPage />);
    const table = await screen.findByRole("table", { name: "Holds and requests" });
    expect(within(table).getByText(/Placed by Ada alone \(self-approved, flagged\)/)).toBeTruthy();
    expect(within(table).getByText("Data of Bob")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Holds and requests (2)" })).toBeTruthy();
    await userEvent.click(
      within(table).getByRole("button", { name: "Place the hold on Finance (Whole team)" }),
    );
    expect(calls.some((c) => c.method === "POST")).toBe(false);
    await answerConfirm(/^Place the legal hold on /, "Place");
    await screen.findByText(/purges of this data are suspended/);
    expect(calls.some((c) => c.method === "POST" && c.url.endsWith("/h-1/approve"))).toBe(true);
  });

  it("asks to release with a reason, and approves another admin's release", async () => {
    const calls = stubApi({
      "GET /v1/site/legal-hold": [200, { holds: [ACTIVE, RELEASING], selfApprovalAllowed: false }],
      "GET /v1/site/teams": [200, TEAMS],
      "POST /v1/site/legal-hold/h-2/release": [200, { hold: ACTIVE }],
      "POST /v1/site/legal-hold/h-3/release/approve": [
        200,
        { hold: hold({ id: "h-3", status: "released" }) },
      ],
    });
    renderSite(<LegalHoldPage />);
    const table = await screen.findByRole("table", { name: "Holds and requests" });
    expect(within(table).getByText(/Matter settled/)).toBeTruthy();
    await userEvent.click(
      within(table).getByRole("button", {
        name: "Ask to release the hold on Finance (Data of Bob)",
      }),
    );
    const panel = await screen.findByRole("dialog", {
      name: "Ask to release the hold on Finance (Data of Bob)",
    });
    const form = within(panel).getByRole("form", { name: "Ask to release a legal hold" });
    await userEvent.type(within(form).getByLabelText("Why can it end?"), "The case was closed");
    await userEvent.click(within(form).getByRole("button", { name: "Ask to release" }));
    await screen.findByText(/stays in force until a second site admin approves/);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const ask = must(calls.find((c) => c.url.endsWith("/h-2/release")));
    expect(JSON.parse(String(ask.body))).toEqual({ reason: "The case was closed" });

    await userEvent.click(
      within(await screen.findByRole("table", { name: "Holds and requests" })).getByRole("button", {
        name: "Approve the release of the hold on Finance (Whole team)",
      }),
    );
    await answerConfirm(/^Release the legal hold on /, "Approve release");
    await screen.findByText(/purges of this data may resume/);
    expect(calls.some((c) => c.url.endsWith("/h-3/release/approve"))).toBe(true);
  });
});

const siteHold = (over: Record<string, unknown> = {}) => {
  const { team: _t, scope: _s, subject: _u, ...rest } = hold({ id: "s-1", ...over });
  return rest;
};

describe("Site-wide legal hold (KOBE-647)", () => {
  it("requests a Site-wide hold with a reason, and a second admin places one", async () => {
    const calls = stubApi({
      "GET /v1/site/legal-hold": [200, { holds: [], selfApprovalAllowed: false }],
      "GET /v1/site/teams": [200, TEAMS],
      "GET /v1/site/site-legal-hold": [
        200,
        { holds: [siteHold()], active: false, selfApprovalAllowed: false },
      ],
      "POST /v1/site/site-legal-hold": [201, { hold: siteHold({ id: "s-2" }) }],
      "POST /v1/site/site-legal-hold/s-1/approve": [200, { hold: siteHold({ status: "active" }) }],
    });
    renderSite(<LegalHoldPage />);
    await screen.findByText("Site memory is not held");
    expect(screen.getByRole("heading", { name: "Site-wide holds (1)" })).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Request a Site-wide hold" }));
    const panel = await screen.findByRole("dialog", { name: "Request a Site-wide hold" });
    const form = within(panel).getByRole("form", { name: "Request a Site-wide legal hold" });
    await userEvent.type(
      within(form).getByLabelText("Reason for the Site-wide hold"),
      "Litigation matter 9",
    );
    await userEvent.click(within(form).getByRole("button", { name: "Request Site-wide hold" }));
    await screen.findByText(/Requested a Site-wide hold. A second site admin must place it/);
    const post = must(calls.find((c) => c.method === "POST"));
    expect(post.url).toBe("/v1/site/site-legal-hold");
    expect(JSON.parse(String(post.body))).toEqual({ reason: "Litigation matter 9" });

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const table = await screen.findByRole("table", { name: "Site-wide holds" });
    await userEvent.click(
      within(table).getByRole("button", {
        name: "Place the hold on Site memory (requested by Ivy)",
      }),
    );
    await answerConfirm(/^Place the Site-wide legal hold\?/, "Place");
    await screen.findByText(/Site memories and their versions are kept/);
    expect(calls.some((c) => c.method === "POST" && c.url.endsWith("/s-1/approve"))).toBe(true);
  });
});

describe("site legal hold confirmation", () => {
  it("sends nothing when the decision is cancelled", async () => {
    const calls = stubApi({
      "GET /v1/site/legal-hold": [200, { holds: [hold()], selfApprovalAllowed: false }],
      "GET /v1/site/teams": [200, TEAMS],
    });
    renderSite(<LegalHoldPage />);
    const table = await screen.findByRole("table", { name: "Holds and requests" });
    const deny = within(table).getByRole("button", {
      name: "Deny the hold on Finance (Whole team)",
    });
    expect(deny.getAttribute("data-variant")).toBe("danger");
    await userEvent.click(deny);
    await answerConfirm(/^Deny the legal hold on /, "Cancel");
    expect(calls.filter((c) => c.method !== "GET")).toEqual([]);
  });
});

describe("legal hold lists (KOBE-997)", () => {
  it("shows a request error inside the panel and keeps it open", async () => {
    stubApi({
      "GET /v1/site/legal-hold": [200, { holds: [hold()], selfApprovalAllowed: false }],
      "GET /v1/site/teams": [200, TEAMS],
      "GET /v1/site/teams/t-1/members": [200, ROSTER],
      "POST /v1/site/legal-hold": [409, { code: "conflict", message: "Already held" }],
    });
    renderSite(<LegalHoldPage />);
    await screen.findByRole("table", { name: "Holds and requests" });
    await userEvent.click(screen.getByRole("button", { name: "Request a hold" }));
    const panel = await screen.findByRole("dialog", { name: "Request a hold" });
    await userEvent.selectOptions(within(panel).getByLabelText("Team"), "t-1");
    await userEvent.type(within(panel).getByLabelText("Reason"), "Litigation matter 7");
    await userEvent.click(within(panel).getByRole("button", { name: "Request hold" }));
    expect((await within(panel).findByRole("alert")).textContent).toMatch(/Already held/);
    expect(screen.getByRole("dialog", { name: "Request a hold" })).toBeTruthy();
  });

  it("has no axe violations with holds and the Site-wide list", async () => {
    stubApi({
      "GET /v1/site/legal-hold": [
        200,
        { holds: [hold(), ACTIVE, RELEASING], selfApprovalAllowed: false },
      ],
      "GET /v1/site/teams": [200, TEAMS],
      "GET /v1/site/site-legal-hold": [
        200,
        { holds: [], active: false, selfApprovalAllowed: false },
      ],
    });
    const { container } = renderSite(<LegalHoldPage />);
    await screen.findByRole("table", { name: "Holds and requests" });
    await screen.findByText("No Site-wide holds yet.");
    expect(screen.getAllByRole("button", { name: "Request a Site-wide hold" })).toHaveLength(2);
    const result = await axe.run(container, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
      rules: { "color-contrast": { enabled: false } },
    });
    expect(result.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
  });
});

describe("audit log privacy setting", () => {
  it("saves how long audit events keep IP addresses", async () => {
    const calls = stubApi({
      "GET /v1/site/settings": [200, { requireTwoFactor: false, auditPiiRetentionHours: 12 }],
      "PUT /v1/site/settings": [200, { requireTwoFactor: false, auditPiiRetentionHours: 48 }],
    });
    renderSite(<SettingsPage />, "admin");
    const form = await screen.findByRole("form", { name: "Audit log privacy" });
    const input = within(form).getByRole("spinbutton");
    await userEvent.clear(input);
    await userEvent.type(input, "48");
    await userEvent.click(within(form).getByRole("button", { name: "Save retention" }));
    await screen.findByText(/for 48 hours/);
    const put = must(calls.find((c) => c.method === "PUT"));
    expect(JSON.parse(String(put.body))).toEqual({ auditPiiRetentionHours: 48 });
  });
});
