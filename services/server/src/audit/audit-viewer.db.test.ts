import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SYSTEM_ACTOR, auditStandalone, type AuditEvent } from "@kaiju/db";
import { appendBackdatedAuditRow } from "@kaiju/db/testing";
import { AUDIT_SEARCHES_PER_MINUTE } from "../routes/site-audit.js";
import { sweepAuditPii } from "./pii-sweeper.js";
import type { TestBrowser } from "../testing/browser.js";
import { openHarness, type Harness } from "../testing/harness.js";

/**
 * KOBE-972: what the audit log viewer asks of `/v1/site/audit` and `/v1/team/audit`: free-text
 * search (`q`, behind the Site wall on the Site log), the live tail (`after`), event permalinks
 * (`/events/{id}`, within each view) and exports of the filtered view.
 */
let h: Harness;
let owner: TestBrowser;
let admin: TestBrowser;
let alice: TestBrowser;
let bob: TestBrowser;
let member: TestBrowser;
let finance = "";
let marketing = "";

const SETUP_TOKEN = "setup-token-for-harness-tests-01";
const token = () => `tok${randomUUID().replaceAll("-", "").slice(0, 12)}`;

const record = (event: AuditEvent) => auditStandalone(h.deps.database.db, event);

const appLink = (teamId: string, host: string): AuditEvent => ({
  action: "mcp.app_link_opened",
  teamId,
  actor: SYSTEM_ACTOR,
  target: {
    connectorId: randomUUID(),
    userId: randomUUID(),
    uri: "ui://catalyst/explorer",
    templateSha256: "b".repeat(64),
    host,
    via: "allowlist",
  },
});

interface Listed {
  readonly id: string;
  readonly seq: number;
  readonly teamId: string | null;
  readonly action: string;
  readonly target: Record<string, unknown>;
}

const events = (res: { json: { events: Listed[] } }) => res.json.events;
const lines = (text: string) =>
  text
    .trim()
    .split("\n")
    .filter((l) => l !== "")
    .map((l) => JSON.parse(l) as Listed);

beforeAll(async () => {
  h = await openHarness();
  const setup = await h.browser().post("/v1/setup", {
    setupToken: SETUP_TOKEN,
    email: "owner@viewer.test",
    name: "Owner",
    password: "a long enough password",
  });
  expect(setup.status).toBe(201);
  await h.createUser("admin@viewer.test", "admin");
  const aliceId = await h.createUser("alice@viewer.test");
  const bobId = await h.createUser("bob@viewer.test");
  await h.createUser("member@viewer.test");
  owner = await h.signIn("owner@viewer.test");
  admin = await h.signIn("admin@viewer.test");
  alice = await h.signIn("alice@viewer.test");
  bob = await h.signIn("bob@viewer.test");
  member = await h.signIn("member@viewer.test");
  finance = (
    await admin.post("/v1/site/teams", { slug: "finance", name: "Finance", adminUserId: aliceId })
  ).json.team.id;
  marketing = (
    await admin.post("/v1/site/teams", {
      slug: "marketing",
      name: "Marketing",
      adminUserId: bobId,
    })
  ).json.team.id;
  await alice.put("/v1/me/teams/active", { teamId: finance });
  await bob.put("/v1/me/teams/active", { teamId: marketing });
});

afterAll(async () => {
  await h?.close();
});

describe("search (q)", () => {
  it("finds events by a target value in both views, each within its own scope", async () => {
    const host = token();
    await record(appLink(finance, `${host}.example`));
    await record(appLink(marketing, `${host}.example`));
    const site = events(await admin.get(`/v1/site/audit?q=${host}`));
    expect(site.map((e) => e.teamId).sort()).toEqual([finance, marketing].sort());
    const mine = events(await alice.get(`/v1/team/audit?q=${host.toUpperCase()}`));
    expect(mine.map((e) => e.teamId)).toEqual([finance]);
    const narrowed = events(await admin.get(`/v1/site/audit?q=${host}&teamId=${marketing}`));
    expect(narrowed.map((e) => e.teamId)).toEqual([marketing]);
  });

  it("Site wall: never matches a value the Site view hides; the Workspace's own log does", async () => {
    const threadId = randomUUID();
    const folder = token();
    await record({
      action: "thread.moved",
      teamId: finance,
      actor: SYSTEM_ACTOR,
      target: { threadId, from: null, to: null },
    });
    await record({
      action: "thread_folder.renamed",
      teamId: finance,
      actor: SYSTEM_ACTOR,
      target: { folderId: randomUUID(), from: `${folder}-old`, to: `${folder}-new` },
    });
    expect(events(await admin.get(`/v1/site/audit?q=${threadId}`))).toEqual([]);
    expect(events(await admin.get(`/v1/site/audit?q=${folder}`))).toEqual([]);
    const site = await owner.get(`/v1/site/audit/export?format=jsonl&q=${folder}`);
    expect(site.status).toBe(200);
    expect(lines(site.text)).toEqual([]);
    expect(events(await alice.get(`/v1/team/audit?q=${threadId}`))).toHaveLength(1);
    expect(events(await alice.get(`/v1/team/audit?q=${folder}`))).toHaveLength(1);
  });

  it("Site wall: a skill draft's name and a tool call's reason are hidden (Chris, 2026-12-14)", async () => {
    const draft = token();
    const reason = `${token()}_policy`;
    await record({
      action: "skill.draft.created",
      teamId: finance,
      actor: SYSTEM_ACTOR,
      target: { draftId: randomUUID(), name: draft, startedFrom: "blank" },
    });
    await record({
      action: "mcp.tool_call",
      teamId: finance,
      actor: SYSTEM_ACTOR,
      target: {
        sandboxId: randomUUID(),
        userId: randomUUID(),
        connectorId: randomUUID(),
        tool: "mcp__jira__search",
        decision: "denied",
        reason,
      },
    });
    for (const q of [draft, reason]) {
      expect(events(await admin.get(`/v1/site/audit?q=${q}`)), q).toEqual([]);
      expect(events(await alice.get(`/v1/team/audit?q=${q}`)), q).toHaveLength(1);
    }
    const site = events(await admin.get("/v1/site/audit?category=skill&limit=50")).find(
      (e) => e.action === "skill.draft.created" && e.teamId === finance,
    );
    expect(site?.target).not.toHaveProperty("name");
    const call = events(await admin.get("/v1/site/audit?action=mcp.tool_call&limit=5"))[0];
    expect(call?.target).toMatchObject({ tool: "mcp__jira__search", decision: "denied" });
    expect(call?.target).not.toHaveProperty("reason");
  });

  it("refuses a bad q, and q's on views the caller may not read", async () => {
    expect((await admin.get(`/v1/site/audit?q=${"x".repeat(201)}`)).status).toBe(400);
    // Under 3 characters the trigram index can't help: refused with a hint (review M).
    const short = await alice.get("/v1/team/audit?q=ab");
    expect(short.status).toBe(400);
    expect(short.json.message).toMatch(/3-200 characters/);
    expect((await owner.get("/v1/site/audit/export?format=csv&q=ab")).status).toBe(400);
    expect((await alice.get("/v1/team/audit?q=a%0Ab")).status).toBe(400);
    expect((await member.get("/v1/site/audit?q=x")).status).toBe(403);
  });
});

describe("search rate limit", () => {
  it("allows each admin a number of searches a minute, apart from other reads", async () => {
    // bob: no search of his own yet in this file.
    for (let i = 0; i < AUDIT_SEARCHES_PER_MINUTE; i++) {
      expect((await bob.get(`/v1/team/audit?q=limit-${i}`)).status, `search ${i}`).toBe(200);
    }
    const refused = await bob.get("/v1/team/audit?q=one-more");
    expect(refused.status).toBe(429);
    expect(refused.json.code).toBe("rate_limited");
    // Reads without a search, and the export's own limit, are not counted against it.
    expect((await bob.get("/v1/team/audit?limit=1")).status).toBe(200);
    expect((await bob.get("/v1/team/audit/export?format=csv")).status).toBe(200);
  });
});

describe("live tail (after)", () => {
  it("returns the events after the newest one shown, oldest first, with the filters", async () => {
    const host = token();
    const [newest] = events(await alice.get("/v1/team/audit?limit=1"));
    for (let i = 0; i < 3; i++) await record(appLink(finance, `${host}-${i}.example`));
    await record(appLink(marketing, `${host}-x.example`));
    const tail = events(await alice.get(`/v1/team/audit?after=${newest?.seq}&q=${host}`));
    expect(tail.map((e) => e.target.host)).toEqual([0, 1, 2].map((i) => `${host}-${i}.example`));
    const siteTail = events(await admin.get(`/v1/site/audit?after=${newest?.seq}&q=${host}`));
    expect(siteTail).toHaveLength(4);
  });
});

describe("event permalinks", () => {
  it("open an event in each view, Site-trimmed on the Site, and only the team's own", async () => {
    const threadId = randomUUID();
    await record({
      action: "thread.moved",
      teamId: finance,
      actor: SYSTEM_ACTOR,
      target: { threadId, from: null, to: null },
    });
    const [listed] = events(await alice.get("/v1/team/audit?action=thread.moved&limit=1"));
    const id = listed?.id ?? "";

    const mine = await alice.get(`/v1/team/audit/events/${id}`);
    expect(mine.status).toBe(200);
    expect(mine.json.event).toMatchObject({ id, teamId: finance, target: { threadId } });
    expect(mine.json.event).not.toHaveProperty("ip");
    expect(mine.json.event).not.toHaveProperty("hash");
    expect(mine.json.renamedToolSegments).toBeTypeOf("object");

    const site = await admin.get(`/v1/site/audit/events/${id}`);
    expect(site.status).toBe(200);
    expect(site.json.event).toMatchObject({ id, teamId: finance, target: {} });
    expect(JSON.stringify(site.json)).not.toContain(threadId);
    expect(site.json.event).toHaveProperty("hash");

    // Another Workspace's admin, a member and unknown or malformed ids get nothing.
    expect((await bob.get(`/v1/team/audit/events/${id}`)).status).toBe(404);
    expect((await member.get(`/v1/site/audit/events/${id}`)).status).toBe(403);
    expect((await admin.get(`/v1/site/audit/events/${randomUUID()}`)).status).toBe(404);
    expect((await admin.get("/v1/site/audit/events/not-an-id")).status).toBe(400);
  });

  it("show the client address of a Site event on the Site permalink until it is erased", async () => {
    const { seq } = await auditStandalone(h.deps.database.db, {
      action: "auth.sign_out",
      actor: { kind: "user", id: randomUUID() },
      target: {},
      request: { ip: "203.0.113.7", userAgent: "viewer-test" },
    });
    const [listed] = events(await admin.get(`/v1/site/audit?after=${seq - 1}&limit=1`));
    const site = await admin.get(`/v1/site/audit/events/${listed?.id}`);
    expect(site.json.event).toMatchObject({ ip: "203.0.113.7", userAgent: "viewer-test" });
  });
});

describe("client details past the retention period", () => {
  it("are erased on the server, so a permalink no longer has them", async () => {
    const oldSeq = await appendBackdatedAuditRow(h.admin, { hours: 30 });
    const newSeq = await appendBackdatedAuditRow(h.admin, { hours: 1 });
    await sweepAuditPii(h.deps.database.db);
    const byseq = async (seq: number) => {
      const [listed] = events(await admin.get(`/v1/site/audit?after=${seq - 1}&limit=1`));
      return (await admin.get(`/v1/site/audit/events/${listed?.id}`)).json.event;
    };
    expect(await byseq(oldSeq)).toMatchObject({ seq: oldSeq, ip: null, userAgent: null });
    expect(await byseq(newSeq)).toMatchObject({ seq: newSeq, ip: "203.0.113.7" });
  });
});

describe("export of the filtered view", () => {
  it("narrows each export by the list's filters and records that it was filtered", async () => {
    const host = token();
    await record(appLink(finance, `${host}.example`));
    await record(appLink(finance, `other-${token()}.example`));
    const csv = await alice.get(`/v1/team/audit/export?format=csv&q=${host}`);
    expect(csv.status).toBe(200);
    const rows = csv.text.trim().split("\r\n");
    expect(rows).toHaveLength(2);
    expect(rows[1]).toContain(host);
    const jsonl = lines(
      (await alice.get(`/v1/team/audit/export?format=jsonl&action=mcp.app_link_opened&q=${host}`))
        .text,
    );
    expect(jsonl.map((e) => e.target.host)).toEqual([`${host}.example`]);
    const [exported] = events(await alice.get("/v1/team/audit?action=audit.exported&limit=1"));
    expect(exported?.target).toMatchObject({ format: "jsonl", filtered: true, rows: 1 });

    const site = lines(
      (await owner.get(`/v1/site/audit/export?format=jsonl&teamId=${finance}&q=${host}`)).text,
    );
    expect(site.map((e) => e.teamId)).toEqual([finance]);
    expect((await alice.get("/v1/team/audit/export?format=csv&teamId=x")).status).toBe(400);
    expect((await alice.get("/v1/team/audit/export?format=csv&category=nope")).status).toBe(400);
  });
});
