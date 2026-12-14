import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, inject, it } from "vitest";
import {
  audit,
  auditQuerySchema,
  getAuditEvent,
  getTeamAuditEvent,
  listAuditEvents,
  listTeamAuditEvents,
  type AuditEvent,
  type AuditQuery,
  type AuditSearchWall,
} from "./audit/index.js";
import { createDb } from "./client.js";
import { withTeam } from "./with-team.js";

/**
 * KOBE-972: the audit viewers' free-text search (`q`), the live tail's forward cursor and event
 * permalinks, for the Site log (behind the Site wall) and the Workspace view (its own team only).
 */
const app = createDb(inject("appUrl"), { max: 4 });
afterAll(async () => {
  await app.close();
});

/** A small wall like the Site view's: `host`, `name`, `from`, `to` shown; folder names hidden. */
const WALL: AuditSearchWall = {
  visibleKeys: ["host", "name", "from", "to", "userId", "connectorId", "via"],
  hiddenByAction: { "thread_folder.created": ["name"] },
};

const actor = { kind: "user" as const, id: randomUUID() };
const token = () => `tok${randomUUID().replaceAll("-", "").slice(0, 12)}`;

function inTeam(teamId: string, event: Omit<AuditEvent, "teamId">) {
  return withTeam(app.db, teamId, (tx) => audit(tx, { ...event, teamId } as AuditEvent));
}

const site = (query: AuditQuery) => listAuditEvents(app.db, query, { searchWall: WALL });
const team = (teamId: string, query: AuditQuery) =>
  withTeam(app.db, teamId, (tx) => listTeamAuditEvents(tx, query));

const folder = (name: string): Omit<AuditEvent, "teamId"> => ({
  action: "thread_folder.created",
  actor,
  target: { folderId: randomUUID(), name, parentId: null },
});

const appLink = (host: string): Omit<AuditEvent, "teamId"> => ({
  action: "mcp.app_link_opened",
  actor,
  target: {
    connectorId: randomUUID(),
    userId: randomUUID(),
    uri: "ui://catalyst/explorer",
    templateSha256: "a".repeat(64),
    host,
    via: "allowlist",
  },
});

describe("audit search (q)", () => {
  const teamA = randomUUID();
  const teamB = randomUUID();

  it("matches the action and target values, case-insensitively, newest first", async () => {
    const host = token();
    await inTeam(teamA, appLink(`${host}.example`));
    await inTeam(teamA, appLink(`api.${host}.example`));
    const page = await team(teamA, { q: host.toUpperCase() });
    expect(page.events.map((e) => e.target.host)).toEqual([
      `api.${host}.example`,
      `${host}.example`,
    ]);
    const byAction = await team(teamA, { q: "app_link_OPENED" });
    expect(byAction.events.length).toBeGreaterThanOrEqual(2);
    expect(byAction.events.every((e) => e.action === "mcp.app_link_opened")).toBe(true);
  });

  it("does not match key names or JSON punctuation, only values", async () => {
    await inTeam(teamA, appLink(`${token()}.example`));
    expect((await team(teamA, { q: "templateSha256" })).events).toEqual([]);
    expect((await team(teamA, { q: '":"' })).events).toEqual([]);
  });

  it("treats %, _ and \\ as plain characters", async () => {
    const name = `${token()}_100%\\done "quoted"`;
    await inTeam(teamA, folder(name));
    expect((await team(teamA, { q: "_100%\\done" })).events).toHaveLength(1);
    expect((await team(teamA, { q: '"quoted"' })).events).toHaveLength(1);
    expect((await team(teamA, { q: `${name.slice(0, 15)}x` })).events).toEqual([]);
    // `_` and `%` are not wildcards: no other folder of this team matches "_1%".
    expect((await team(teamA, { q: "00%" })).events.map((e) => e.target.name)).toEqual([name]);
  });

  it("keeps the Workspace view to its own team", async () => {
    const host = token();
    await inTeam(teamB, appLink(`${host}.example`));
    expect((await team(teamA, { q: host })).events).toEqual([]);
    expect((await team(teamB, { q: host })).events).toHaveLength(1);
  });

  it("Site wall: a Site search never matches a value the Site view hides", async () => {
    const name = token();
    const threadId = randomUUID();
    const host = token();
    await inTeam(teamA, folder(name));
    await inTeam(teamA, {
      action: "thread.moved",
      actor,
      target: { threadId, from: null, to: null },
    });
    await inTeam(teamA, appLink(`${host}.example`));
    // The Workspace's own log finds all three.
    expect((await team(teamA, { q: name })).events).toHaveLength(1);
    expect((await team(teamA, { q: threadId })).events).toHaveLength(1);
    // The Site finds the shown host, not the folder name (hidden for this action) or thread id.
    expect((await site({ q: name })).events).toEqual([]);
    expect((await site({ q: threadId })).events).toEqual([]);
    expect((await site({ q: host })).events.map((e) => e.teamId)).toEqual([teamA]);
  });

  it("Site-level events match on every key", async () => {
    const finding = `${token()}@SKILL.md:3`;
    await app.db.transaction((tx) =>
      audit(tx, {
        action: "registry.finding_acknowledged",
        actor,
        target: { registryVersionId: randomUUID(), finding },
      }),
    );
    // `finding` is not on the wall's list, but a site-level event is shown whole.
    const page = await site({ q: finding.slice(0, 15) });
    expect(page.events.map((e) => e.target.finding)).toEqual([finding]);
  });

  it("refuses a Site search without the wall (fails closed)", async () => {
    await expect(listAuditEvents(app.db, { q: "x" })).rejects.toThrow(/searchWall/);
  });

  it("combines with the other filters and keyset pages", async () => {
    const host = token();
    for (let i = 0; i < 5; i++) await inTeam(teamA, appLink(`${host}-${i}.example`));
    const first = await team(teamA, { q: host, limit: 3 });
    expect(first.events).toHaveLength(3);
    const rest = await team(teamA, { q: host, limit: 3, before: first.nextCursor ?? 0 });
    expect(rest.events).toHaveLength(2);
    expect(rest.nextCursor).toBeNull();
    expect((await team(teamA, { q: host, category: "thread" })).events).toEqual([]);
  });

  it("validates q: trimmed, 3-200 characters, no control characters", () => {
    expect(auditQuerySchema.safeParse({ q: "  repo  " }).data?.q).toBe("repo");
    expect(auditQuerySchema.safeParse({ q: " ab " }).success).toBe(false);
    expect(auditQuerySchema.safeParse({ q: "   " }).success).toBe(false);
    expect(auditQuerySchema.safeParse({ q: "x".repeat(201) }).success).toBe(false);
    expect(auditQuerySchema.safeParse({ q: "a\nb" }).success).toBe(false);
  });
});

describe("live tail: events after a cursor", () => {
  const teamA = randomUUID();

  it("returns only newer events, oldest first, with the same filters", async () => {
    const host = token();
    const first = await inTeam(teamA, appLink(`${host}.example`));
    const newer = [];
    for (let i = 0; i < 3; i++) newer.push(await inTeam(teamA, appLink(`${host}.example`)));
    await inTeam(teamA, folder(token()));
    const tail = await team(teamA, { after: first.seq, q: host });
    expect(tail.events.map((e) => e.seq)).toEqual(newer.map((e) => e.seq));
    expect(tail.nextCursor).toBeNull();
    const siteTail = await site({ after: first.seq, teamId: teamA, q: host });
    expect(siteTail.events.map((e) => e.seq)).toEqual(newer.map((e) => e.seq));
  });
});

describe("event permalinks", () => {
  const teamA = randomUUID();
  const teamB = randomUUID();

  it("finds an event by id: the Site any event, a Workspace only its own", async () => {
    const own = await inTeam(teamA, appLink(`${token()}.example`));
    const other = await inTeam(teamB, appLink(`${token()}.example`));
    const [ownEvent] = (await team(teamA, { limit: 1 })).events;
    expect(ownEvent?.seq).toBe(own.seq);
    const id = ownEvent?.id ?? "";

    const found = await withTeam(app.db, teamA, (tx) => getTeamAuditEvent(tx, id));
    expect(found?.seq).toBe(own.seq);
    expect(Object.keys(found ?? {}).sort()).toEqual(
      ["action", "actor", "at", "id", "seq", "target", "teamId"].sort(),
    );
    // Another Workspace, or no Workspace at all, gets nothing for that id.
    expect(await withTeam(app.db, teamB, (tx) => getTeamAuditEvent(tx, id))).toBeNull();
    expect(await app.db.transaction((tx) => getTeamAuditEvent(tx, id))).toBeNull();

    const siteFound = await getAuditEvent(app.db, id);
    expect(siteFound?.seq).toBe(own.seq);
    expect(siteFound).toHaveProperty("hash");
    const [otherEvent] = (await team(teamB, { limit: 1 })).events;
    expect((await getAuditEvent(app.db, otherEvent?.id ?? ""))?.seq).toBe(other.seq);
    expect(await getAuditEvent(app.db, randomUUID())).toBeNull();
  });
});
