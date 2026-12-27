// @vitest-environment happy-dom
import { cleanup, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { canSee, findSection } from "../../lib/admin/nav/registry";
import { must } from "../../lib/testing/must";
import { SiteAuditPage, WORKSPACE_HINT_TEXT } from "./site/audit-page";
import { clientDetailsVisible, plainValue } from "./audit/event-text";
import { localToIso } from "./audit/local-time";
import { forbidNativeConfirm, ME, renderSite, stubApi, summary } from "./testing";

beforeEach(forbidNativeConfirm);
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

const LIST = "GET /v1/site/audit?limit=50";
const INTEGRITY = "GET /v1/site/audit/integrity";
const TEAM_ID = "00000000-0000-4000-8000-0000000000aa";
const BOB_ID = "00000000-0000-4000-8000-0000000000bb";
const HOUR = 3_600_000;
const ago = (hours: number) => new Date(Date.now() - hours * HOUR).toISOString();

const event = (over: Record<string, unknown>) => ({
  id: "e-1",
  seq: 10,
  at: ago(1),
  teamId: null,
  actor: { kind: "user", id: BOB_ID, name: "Bob", email: "bob@x.io" },
  action: "identity.member.removed",
  target: { userId: BOB_ID },
  ip: "203.0.113.7",
  userAgent: "Firefox/140",
  prevHash: "a".repeat(64),
  hash: "b".repeat(64),
  ...over,
});

const VERIFIED = {
  ok: true,
  checked: 10,
  head: { seq: 10, hash: "c".repeat(64) },
  anchor: { seq: 10, hash: "c".repeat(64), at: ago(0), mac: "d".repeat(64) },
};

function stubPage(routes: Record<string, unknown> = {}) {
  return stubApi({
    "GET /v1/site/users": [
      200,
      {
        users: [
          { ...ME, siteRole: "admin" },
          { id: BOB_ID, name: "Bob", email: "bob@x.io" },
        ],
      },
    ],
    "GET /v1/site/teams": [200, { teams: [{ id: TEAM_ID, slug: "fin", name: "Finance" }] }],
    "GET /v1/site/settings": [200, { requireTwoFactor: false, auditPiiRetentionHours: 12 }],
    [INTEGRITY]: [200, VERIFIED],
    [LIST]: [200, { events: [event({})], nextCursor: null }],
    ...(routes as Record<string, readonly [number, unknown?]>),
  });
}

const grid = () => screen.findByRole("grid", { name: "Audit events, newest first" });

/** Opens row `n` (1 = newest) and returns the detail panel. */
async function openRow(n: number) {
  await userEvent.click(must(within(await grid()).getAllByRole("row")[n]));
  return screen.findByRole("dialog");
}

describe("Site audit log (KOBE-291, KOBE-972)", () => {
  it("is a site admin section", () => {
    const section = must(findSection("site", "audit"));
    expect(section.status.kind).toBe("ready");
    const access = (siteRole: "owner" | "admin" | "user") =>
      ({ console: "site", user: ME, siteRole }) as const;
    expect(canSee(section, access("admin"))).toBe(true);
    expect(canSee(section, access("owner"))).toBe(true);
    expect(canSee(section, access("user"))).toBe(false);
  });

  it("lists one-line rows with time, actor, Workspace, action and target, and only reads", async () => {
    const calls = stubPage({
      [LIST]: [
        200,
        {
          events: [
            event({}),
            event({
              id: "e-2",
              seq: 9,
              teamId: TEAM_ID,
              actor: { kind: "system", id: null, name: null, email: null },
              action: "sandbox.runtime_tampered",
              target: { sandboxId: "sb-1", runKind: "message" },
              ip: null,
              userAgent: null,
            }),
          ],
          nextCursor: null,
        },
      ],
    });
    renderSite(<SiteAuditPage />);
    const rows = within(await grid()).getAllByRole("row");
    expect(rows).toHaveLength(3);
    expect(must(rows[1]).textContent).toMatch(/Bob.*Site.*identity\.member\.removed.*userId=/);
    expect(must(rows[2]).textContent).toMatch(
      /Kaiju \(system\).*Finance.*sandbox\.runtime_tampered.*sandboxId=sb-1 runKind=message/,
    );
    // Client details are never in a row, only in the detail panel.
    expect(must(rows[1]).textContent).not.toContain("203.0.113.7");
    expect(screen.getByText(/shown for 12 hours after each event/)).toBeTruthy();
    expect(calls.every((c) => c.method === "GET")).toBe(true);
    expect(screen.queryByRole("button", { name: /delete|edit|remove event/i })).toBeNull();
  });

  it("says Workspace events show only Site-safe details, also to search, and where the full record is", async () => {
    stubPage();
    renderSite(<SiteAuditPage />);
    await grid();
    const events = screen.getByRole("region", { name: "Events" });
    const hint = within(events).getByText(WORKSPACE_HINT_TEXT);
    expect(WORKSPACE_HINT_TEXT).toMatch(/search matches only those/);
    expect(
      hint.compareDocumentPosition(await grid()) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("opens an event's details: when, who, Workspace, client and the event as JSON", async () => {
    stubPage();
    renderSite(<SiteAuditPage />);
    const panel = await openRow(1);
    expect(
      within(panel).getByRole("heading", { name: "Event 10: identity.member.removed" }),
    ).toBeTruthy();
    expect(panel.textContent).toMatch(/Bob.*bob@x\.io/);
    expect(panel.textContent).toContain("203.0.113.7");
    expect(panel.textContent).toContain("Firefox/140");
    const json = within(panel).getByRole("group", { name: "Event as JSON" });
    expect(json.textContent).toContain('"userId": ');
    // Chain fields are not part of the viewer's event.
    expect(panel.textContent).not.toContain("a".repeat(64));
  });

  it("doesn't verify the chain on open: it says so until Verify chain is pressed", async () => {
    const calls = stubPage();
    renderSite(<SiteAuditPage />);
    await grid();
    const region = screen.getByRole("region", { name: "Chain integrity" });
    expect(within(region).getByText("Not verified yet.")).toBeTruthy();
    expect(summary(calls)).not.toContain(INTEGRITY);

    await userEvent.click(within(region).getByRole("button", { name: "Verify chain" }));
    expect(await within(region).findByText("Chain verified")).toBeTruthy();
    // Announced politely, with the count.
    expect(within(region).getByRole("status").textContent).toMatch(
      /^Chain verified at .*: 10 events\.$/,
    );
    expect(
      within(region)
        .getByText(/Last checked/)
        .querySelector("time")
        ?.getAttribute("datetime"),
    ).toBe(VERIFIED.anchor.at);
    expect(region.textContent).toMatch(/All 10 events chain correctly, up to event #10/);
    expect(region.textContent).toContain(`10:${"c".repeat(64)}`);
    expect(region.textContent).toContain("d".repeat(64));
    expect(within(region).queryByText("Not verified yet.")).toBeNull();
    expect(summary(calls).filter((c) => c === INTEGRITY)).toHaveLength(1);
  });

  it("names the first broken event, and keeps it when the rate limit refuses a new check", async () => {
    const calls = stubPage({
      [INTEGRITY]: [
        [
          200,
          {
            ok: false,
            checked: 4,
            head: null,
            problem: { seq: 4, kind: "hash_mismatch" },
            anchor: null,
          },
        ],
        [429, { code: "rate_limited", message: "Try the check again in a minute." }],
      ],
    });
    renderSite(<SiteAuditPage />);
    await grid();
    const region = screen.getByRole("region", { name: "Chain integrity" });
    const verify = within(region).getByRole("button", { name: "Verify chain" });
    await userEvent.click(verify);
    const note = await within(region).findByRole("note");
    expect(note.textContent).toMatch(/The chain is broken/);
    expect(note.textContent).toMatch(/Event #4: its contents do not match its hash/);
    const live = within(region).getByRole("status");
    expect(live.textContent).toMatch(
      /^Chain verification failed at .*: the chain is broken at event #4\.$/,
    );
    expect(region.textContent).toMatch(/Last checked/);

    await userEvent.click(verify);
    expect(await within(region).findAllByText(/^Try again in a minute/)).toHaveLength(2);
    expect(live.textContent).toMatch(/^Try again in a minute/);
    // The refusal is a warning, not an error, and the previous result stays, marked as such.
    expect(within(region).queryByRole("alert")).toBeNull();
    expect(region.textContent).toMatch(/Previous result, checked/);
    expect(region.textContent).toMatch(/Event #4/);
    expect(summary(calls).filter((c) => c === INTEGRITY)).toHaveLength(2);
  });

  it("explains a refused action name, and shows other refusals as they come", async () => {
    window.history.replaceState(null, "", "/admin/site/audit?action=sandbox.runtime_tamperd");
    stubPage({
      "GET /v1/site/audit?limit=50&action=sandbox.runtime_tamperd": [
        400,
        { code: "invalid_request", message: "Check the filters: limit 1-200, …" },
      ],
    });
    renderSite(<SiteAuditPage />);
    expect(await screen.findByText(/No action is called/, { selector: "p" })).toBeTruthy();
    expect(screen.getByText("sandbox.runtime_tamperd", { selector: "code" })).toBeTruthy();
    cleanup();
    window.history.replaceState(null, "", "/");

    stubPage({
      [LIST]: [403, { code: "forbidden", message: "You don't have permission to do that." }],
    });
    renderSite(<SiteAuditPage />);
    expect((await screen.findByRole("alert")).textContent).toMatch(/don't have permission/);
    expect(screen.queryByRole("grid")).toBeNull();
  });
});

describe("what the audit page never shows", () => {
  it("hides the IP and user agent once the erasure period has passed, even if sent", async () => {
    stubPage({
      [LIST]: [
        200,
        {
          events: [
            event({ id: "new", seq: 2, at: ago(1), ip: "198.51.100.1", userAgent: "New/1" }),
            event({ id: "old", seq: 1, at: ago(13), ip: "198.51.100.2", userAgent: "Old/1" }),
          ],
          nextCursor: null,
        },
      ],
    });
    renderSite(<SiteAuditPage />);
    const fresh = await openRow(1);
    expect(fresh.textContent).toContain("198.51.100.1");
    await userEvent.keyboard("{Escape}");
    const old = await openRow(2);
    expect(old.textContent).not.toContain("198.51.100.2");
    expect(old.textContent).not.toContain("Old/1");
    expect(old.textContent).toContain("Not shown");
  });

  it("hides every IP and user agent when the erasure period can't be read", async () => {
    stubPage({ "GET /v1/site/settings": [403, { code: "forbidden", message: "No." }] });
    renderSite(<SiteAuditPage />);
    expect(await screen.findByText(/hidden: the erasure period could not be read/)).toBeTruthy();
    const panel = await openRow(1);
    expect(panel.textContent).not.toContain("203.0.113.7");
  });

  it("on a resource read, says the URI is not recorded and compares one in the browser (KOBE-1123)", async () => {
    const { createHash } = await import("node:crypto");
    const uriSha256 = createHash("sha256").update("docs://a/readme.md", "utf8").digest("hex");
    const api = stubPage({
      [LIST]: [
        200,
        {
          events: [
            event({
              teamId: TEAM_ID,
              action: "mcp.resource_read",
              target: { uriSha256, scheme: "docs", decision: "allowed" },
            }),
          ],
          nextCursor: null,
        },
      ],
    });
    renderSite(<SiteAuditPage />);
    const panel = await openRow(1);
    expect(panel.textContent).toContain("The resource's URI is not recorded");
    const before = api.filter((c) => `${c.url} ${String(c.body ?? "")}`.includes("readme")).length;
    await userEvent.type(
      within(panel).getByRole("textbox", { name: "URI to compare" }),
      "docs://a/readme.md",
    );
    await userEvent.click(within(panel).getByRole("button", { name: "Compare" }));
    expect(await within(panel).findByText("This event is a read of that URI.")).toBeTruthy();
    expect(api.filter((c) => `${c.url} ${String(c.body ?? "")}`.includes("readme")).length).toBe(
      before,
    );
    expect(before).toBe(0);
  });

  it("explains names recorded before the rename with the name they have now (KOBE-826)", async () => {
    stubPage({
      [LIST]: [
        200,
        {
          events: [
            event({ action: "mcp.tool_call", target: { tool: "mcp__kobe__docs_index" } }),
            event({
              id: "e-3",
              seq: 8,
              action: "site.settings.updated",
              target: { setting: "kobe_mcp_mode", value: "admin" },
            }),
          ],
          nextCursor: null,
          renamedToolSegments: { kobe: "kaiju" },
        },
      ],
    });
    renderSite(<SiteAuditPage />);
    expect((await openRow(1)).textContent).toContain(
      "mcp__kobe__docs_index (before the rename; now mcp__kaiju__docs_index)",
    );
    await userEvent.keyboard("{Escape}");
    expect((await openRow(2)).textContent).toContain(
      "kobe_mcp_mode (before the rename; now kaiju_mcp_mode)",
    );
  });

  it("renders event fields as plain text and leaves out fields it does not show", async () => {
    stubPage({
      [LIST]: [
        200,
        {
          events: [
            event({
              target: {
                name: '<img src=x onerror="alert(1)">',
                url: "javascript:alert(1)",
                nested: { b: "<b>bold</b>" },
              },
              piiSalt: "SALT-SHOULD-NOT-SHOW",
              piiCommitment: "COMMIT-SHOULD-NOT-SHOW",
            }),
          ],
          nextCursor: null,
        },
      ],
    });
    const { container } = renderSite(<SiteAuditPage />);
    const g = await grid();
    expect(g.textContent).toContain('name=<img src=x onerror="alert(1)">');
    expect(g.textContent).toContain('nested={"b":"<b>bold</b>"}');
    const panel = await openRow(1);
    expect(panel.textContent).toContain('"<b>bold</b>"');
    for (const root of [container, panel]) {
      expect(root.querySelector("img, b, script")).toBeNull();
      expect(within(root).queryByRole("link", { name: /javascript/ })).toBeNull();
    }
    for (const hidden of [
      "SALT-SHOULD-NOT-SHOW",
      "COMMIT-SHOULD-NOT-SHOW",
      "a".repeat(64),
      "b".repeat(64),
    ]) {
      expect(container.textContent).not.toContain(hidden);
      expect(panel.textContent).not.toContain(hidden);
    }
  });
});

describe("audit page helpers", () => {
  it("shows client details only inside the erasure period", () => {
    const now = Date.parse("2026-10-15T12:00:00Z");
    expect(clientDetailsVisible("2026-10-15T01:00:00Z", 12, now)).toBe(true);
    expect(clientDetailsVisible("2026-10-15T00:00:00Z", 12, now)).toBe(false);
    expect(clientDetailsVisible("2026-10-15T11:00:00Z", null, now)).toBe(false);
    expect(clientDetailsVisible("not a date", 12, now)).toBe(false);
  });

  it("turns values into text", () => {
    expect(plainValue("x")).toBe("x");
    expect(plainValue(3)).toBe("3");
    expect(plainValue(null)).toBe("null");
    expect(plainValue({ a: [1] })).toBe('{"a":[1]}');
  });

  it("makes To include its whole minute, and leaves From at its start", () => {
    const to = must(localToIso("2026-10-15T10:30", { endOfMinute: true }));
    const from = must(localToIso("2026-10-15T10:30"));
    expect(Date.parse(to) - Date.parse(from)).toBe(59_999);
    expect(localToIso("2026-10-15T10:30:15", { endOfMinute: true })).toBe(
      localToIso("2026-10-15T10:30:15"),
    );
    expect(localToIso("")).toBeUndefined();
  });
});
