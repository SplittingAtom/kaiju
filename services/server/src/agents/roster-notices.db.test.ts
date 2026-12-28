import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDatabase, testServerUrl, type TestDatabase } from "@kaiju/db/testing";
import { createApp } from "../app.js";
import { createServerDeps, type ServerDeps } from "../deps.js";
import { deliverNotificationEmails } from "../notifications/email.js";
import { waitForAppSessionsToClose } from "../testing/app-sessions.js";
import { TestBrowser } from "../testing/browser.js";
import { MemoryMailer } from "../testing/mailer.js";
import { publishVersion } from "../testing/publish-version.js";
import { fakeIsolation } from "../testing/isolation.js";

/**
 * Agents roster notices (KOBE-1146 email, KOBE-1148 owner notices; spec agents-roster §6.4,
 * §7.9): who is told of a proposal, a decision, and an admin's assign, pin behind, suspend and
 * remove; never the actor; only members of the roster's Workspace for a team roster; a site
 * roster's notices in the recipient's home Workspace; proposals and decisions emailed. Own
 * throwaway database.
 */
const PUBLIC_URL = "http://kaiju.test";
const PASSWORD = "a long enough password";
const ANY = { "if-match": "*" };

type Person = "sam" | "alice" | "bob" | "carol" | "dave";
// Finance: alice team_admin, bob contributor, carol member, sam member (and site admin).
// Marketing: dave contributor.
const PEOPLE: readonly Person[] = ["sam", "alice", "bob", "carol", "dave"];
const ids = {} as Record<Person, string>;
const as = {} as Record<Person, TestBrowser>;
const finance = randomUUID();
const marketing = randomUUID();
const mailer = new MemoryMailer();

let database: TestDatabase;
let deps: ServerDeps;
let app: ReturnType<typeof createApp>;

async function sql<T extends pg.QueryResultRow>(text: string, args: unknown[] = []) {
  const admin = new pg.Client({ connectionString: database.adminUrl });
  await admin.connect();
  try {
    return (await admin.query<T>(text, args)).rows;
  } finally {
    await admin.end();
  }
}

beforeAll(async () => {
  database = await createTestDatabase(testServerUrl());
  deps = createServerDeps({
    isolation: fakeIsolation().probe,
    databaseUrl: database.appUrl,
    publicUrl: PUBLIC_URL,
    authSecret: "t".repeat(48),
    setupToken: "setup-token-for-roster-notices-01",
    trustedProxies: ["127.0.0.1/32"],
    mailer,
  });
  app = createApp(deps);
  for (const who of PEOPLE) {
    const user = await deps.createUserWithPassword(
      { email: `${who}@notices.test`, name: who, password: PASSWORD },
      who === "sam" ? { siteRole: "admin" } : {},
    );
    ids[who] = user.id;
  }
  await sql(
    `INSERT INTO teams (id, slug, name) VALUES ($1, 'finance', 'Finance'), ($2, 'marketing', 'Marketing')`,
    [finance, marketing],
  );
  const members: [string, Person, string][] = [
    [finance, "alice", "team_admin"],
    [finance, "bob", "contributor"],
    [finance, "carol", "member"],
    [finance, "sam", "member"],
    [marketing, "dave", "contributor"],
  ];
  for (const [team, who, role] of members) {
    await sql(`INSERT INTO team_members (team_id, user_id, role) VALUES ($1, $2, $3)`, [
      team,
      ids[who],
      role,
    ]);
  }
  for (const who of PEOPLE) {
    const b = new TestBrowser(app, PUBLIC_URL);
    const res = await b.post("/api/auth/sign-in/email", {
      email: `${who}@notices.test`,
      password: PASSWORD,
    });
    expect(res.status).toBe(200);
    as[who] = b;
    const team = who === "dave" ? marketing : finance;
    const active = await b.put("/v1/me/teams/active", { teamId: team });
    expect(active.status, JSON.stringify(active.json)).toBe(200);
    b.team = team;
  }
});

afterAll(async () => {
  await deps?.close();
  if (database) {
    await waitForAppSessionsToClose(database.appRole);
    await database.drop();
  }
});

beforeEach(async () => {
  await sql(`DELETE FROM notifications`);
  mailer.sent.length = 0;
});

async function publish(who: Person, id: string) {
  const pub = await publishVersion(
    deps.database.db,
    { scope: "personal", ownerUserId: ids[who] },
    id,
    ids[who],
  );
  expect(pub.status, JSON.stringify(pub.json)).toBe(201);
}

async function personal(who: Person, name: string): Promise<string> {
  const created = await as[who].post("/v1/agents", {
    scope: "personal",
    frontmatter: { name, description: `${name} helps` },
    prompt: `You are ${name}.`,
  });
  expect(created.status, JSON.stringify(created.json)).toBe(201);
  const id = created.json.agent.id as string;
  await publish(who, id);
  return id;
}

async function republish(who: Person, id: string, name: string) {
  const res = await as[who].request(
    "PUT",
    `/v1/agents/${id}`,
    { frontmatter: { name }, prompt: `You are ${name}.` },
    ANY,
  );
  expect(res.status, JSON.stringify(res.json)).toBe(200);
  await publish(who, id);
}

const assign = (who: Person, id: string, target: "team" | "site") =>
  as[who].post(`/v1/agents/${id}/assignments`, { target });
const teamPut = (who: Person, id: string, body: object) =>
  as[who].put(`/v1/team/agent-roster/${id}`, body);
const sitePut = (who: Person, id: string, body: object) =>
  as[who].put(`/v1/site/agent-roster/${id}`, body);
const withdraw = (who: Person, id: string, target: "team" | "site") =>
  as[who].request("DELETE", `/v1/agents/${id}/assignments/${target}`);

type Notice = {
  user: Person;
  team: string;
  kind: string;
  roster: string;
  version: number | null;
  email: boolean;
};
const person = (id: string) => PEOPLE.find((p) => ids[p] === id);

/** Every roster notice of `agent`, who got it where, and whether it is emailed. */
async function notices(agent: string): Promise<Notice[]> {
  const rows = await sql<{
    user_id: string;
    team_id: string;
    kind: string;
    agent_roster: string;
    agent_version: number | null;
    emailed: boolean;
  }>(
    `SELECT n.user_id, n.team_id, n.kind, n.agent_roster, n.agent_version,
            EXISTS (SELECT 1 FROM notification_emails e
                     WHERE e.team_id = n.team_id AND e.notification_id = n.id) AS emailed
       FROM notifications n WHERE n.agent_id = $1 ORDER BY n.created_at, n.kind, n.user_id`,
    [agent],
  );
  return rows.map((r) => ({
    user: person(r.user_id) ?? "sam",
    team: r.team_id === finance ? "finance" : r.team_id === marketing ? "marketing" : r.team_id,
    kind: r.kind,
    roster: r.agent_roster,
    version: r.agent_version,
    email: r.emailed,
  }));
}

const notice = (user: Person, kind: string, extra: Partial<Notice> = {}): Notice => ({
  user,
  team: "finance",
  kind: `agent.roster.${kind}`,
  roster: "team",
  version: null,
  email: false,
  ...extra,
});

describe("team roster proposals (KOBE-1146, §6.4)", () => {
  it("a proposal tells the team admins (emailed), never the proposer", async () => {
    const agent = await personal("carol", "Carol Notes");
    expect((await assign("carol", agent, "team")).status).toBe(202);
    expect(await notices(agent)).toEqual([notice("alice", "proposal_received", { email: true })]);
  });

  it("an approval tells the proposer (emailed); nobody hears their own act", async () => {
    const agent = await personal("carol", "Carol Approve");
    expect((await assign("carol", agent, "team")).status).toBe(202);
    expect((await teamPut("alice", agent, { state: "active" })).status).toBe(200);
    expect(await notices(agent)).toEqual([
      notice("alice", "proposal_received", { email: true }),
      notice("carol", "proposal_approved", { email: true }),
    ]);
  });

  it("a decline tells the proposer, and the email carries no note", async () => {
    const agent = await personal("carol", "Carol Decline");
    expect((await assign("carol", agent, "team")).status).toBe(202);
    expect(await deliverNotificationEmails(deps, finance)).toBe(1);
    const toAlice = mailer.sent.find((m) => m.to === "alice@notices.test");
    expect(toAlice?.subject).toBe(
      "Agent proposal: Carol Decline for the Finance Workspace's roster",
    );
    expect(toAlice?.text).toContain("carol proposed the agent Carol Decline");
    expect(toAlice?.text).toContain(`${PUBLIC_URL}/agents?tab=team`);
    const declined = await teamPut("alice", agent, { state: "removed", note: "secret reason" });
    expect(declined.status, JSON.stringify(declined.json)).toBe(200);
    expect((await notices(agent)).map((n) => n.kind)).toEqual([
      "agent.roster.proposal_received",
      "agent.roster.proposal_declined",
    ]);
    expect(await deliverNotificationEmails(deps, finance)).toBe(1);
    const toCarol = mailer.sent.find((m) => m.to === "carol@notices.test");
    expect(toCarol?.subject).toBe("Declined: Carol Decline for the Finance Workspace's roster");
    expect(toCarol?.text).not.toContain("secret reason");
    expect(toCarol?.text).toContain(`${PUBLIC_URL}/agents?tab=personal`);
  });

  it("a decision drops the admins' unsent proposal emails", async () => {
    const agent = await personal("carol", "Carol Quick");
    expect((await assign("carol", agent, "team")).status).toBe(202);
    expect((await teamPut("alice", agent, { state: "active" })).status).toBe(200);
    expect(await deliverNotificationEmails(deps, finance)).toBe(1);
    expect(mailer.sent.map((m) => m.to)).toEqual(["carol@notices.test"]);
  });

  it("propose, withdraw, propose again: one notice per admin, and no email for it", async () => {
    const agent = await personal("carol", "Carol Loop");
    for (let i = 0; i < 3; i++) {
      expect((await assign("carol", agent, "team")).status).toBe(202);
      expect((await withdraw("carol", agent, "team")).status).toBe(200);
    }
    expect((await assign("carol", agent, "team")).status).toBe(202);
    expect(await notices(agent)).toEqual([notice("alice", "proposal_received", { email: true })]);
    // The one queued email went with the first withdraw; the later proposals queued none.
    expect(await deliverNotificationEmails(deps, finance)).toBe(0);
  });

  it("a member who turned roster emails off still gets the notice, not the email", async () => {
    const off = await as.carol.put("/v1/me/preferences", { roster_emails: false });
    expect(off.status, JSON.stringify(off.json)).toBe(200);
    try {
      const agent = await personal("carol", "Carol Quiet");
      expect((await assign("carol", agent, "team")).status).toBe(202);
      expect(await deliverNotificationEmails(deps, finance)).toBe(1); // alice's
      expect((await teamPut("alice", agent, { state: "removed" })).status).toBe(200);
      expect((await notices(agent)).at(-1)).toEqual(
        notice("carol", "proposal_declined", { email: true }),
      );
      expect(await deliverNotificationEmails(deps, finance)).toBe(0);
      const [row] = await sql<{ status: string; last_error: string | null }>(
        `SELECT e.status, e.last_error FROM notification_emails e
           JOIN notifications n ON n.team_id = e.team_id AND n.id = e.notification_id
          WHERE n.agent_id = $1 AND n.kind = 'agent.roster.proposal_declined'`,
        [agent],
      );
      expect(row).toEqual({ status: "skipped", last_error: "notify_off" });
    } finally {
      await as.carol.put("/v1/me/preferences", { roster_emails: true });
    }
  });

  it("an approval pinned to an older version tells the owner it is pinned behind", async () => {
    const agent = await personal("carol", "Carol Old");
    await republish("carol", agent, "Carol Old Two");
    expect((await assign("carol", agent, "team")).status).toBe(202);
    expect((await teamPut("alice", agent, { state: "active", versionRule: 1 })).status).toBe(200);
    expect((await notices(agent)).slice(1)).toEqual([
      // Same transaction, same time: ordered by kind.
      notice("carol", "pinned_behind", { version: 1 }),
      notice("carol", "proposal_approved", { email: true }),
    ]);
  });
});

describe("the owner hears of an admin's changes (KOBE-1148, §7.9)", () => {
  it("pin behind, suspend and remove tell the owner in-app only; resume and pin to latest do not", async () => {
    const agent = await personal("bob", "Bob Ledger");
    expect((await assign("bob", agent, "team")).status).toBe(201);
    // The owner's own assign tells nobody.
    expect(await notices(agent)).toEqual([]);
    await republish("bob", agent, "Bob Ledger Two");
    expect((await teamPut("alice", agent, { state: "active", versionRule: 2 })).status).toBe(200);
    expect((await teamPut("alice", agent, { state: "active", versionRule: 1 })).status).toBe(200);
    expect((await teamPut("alice", agent, { state: "suspended" })).status).toBe(200);
    expect((await teamPut("alice", agent, { state: "active" })).status).toBe(200);
    expect((await teamPut("alice", agent, { state: "removed" })).status).toBe(200);
    expect(await notices(agent)).toEqual([
      notice("bob", "pinned_behind", { version: 1 }),
      notice("bob", "suspended"),
      notice("bob", "removed"),
    ]);
    expect(await deliverNotificationEmails(deps, finance)).toBe(0);
  });

  it("a builder adding someone's site agent to the team tells its owner (assigned)", async () => {
    const agent = await personal("carol", "Carol Shared");
    expect((await assign("carol", agent, "site")).status).toBe(202);
    expect((await sitePut("sam", agent, { state: "active" })).status).toBe(200);
    await sql(`DELETE FROM notifications`);
    expect((await assign("bob", agent, "team")).status).toBe(201);
    expect(await notices(agent)).toEqual([notice("carol", "assigned")]);
  });

  it("an admin acting on their own agent hears nothing", async () => {
    const agent = await personal("alice", "Alice Own");
    expect((await assign("alice", agent, "team")).status).toBe(201);
    expect((await teamPut("alice", agent, { state: "suspended" })).status).toBe(200);
    expect((await teamPut("alice", agent, { state: "removed" })).status).toBe(200);
    expect(await notices(agent)).toEqual([]);
  });

  it("the bell lists a roster notice with the agent, roster and who acted", async () => {
    const agent = await personal("bob", "Bob Listed");
    expect((await assign("bob", agent, "team")).status).toBe(201);
    expect((await teamPut("alice", agent, { state: "removed" })).status).toBe(200);
    const res = await as.bob.get("/v1/notifications");
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    expect(res.json.notifications[0]).toMatchObject({
      kind: "agent.roster.removed",
      schedule_id: null,
      thread_id: null,
      run_id: null,
      agent_id: agent,
      agent_name: "Bob Listed",
      agent_roster: "team",
      actor_name: "alice",
    });
    expect(res.json.unread_count).toBe(1);
    // Nobody else sees it.
    expect((await as.alice.get("/v1/notifications")).json.notifications).toEqual([]);
  });
});

describe("the site roster (KOBE-1146, KOBE-1148)", () => {
  it("a site proposal tells the Site admins in their home Workspace; the decision the proposer in theirs", async () => {
    const agent = await personal("dave", "Dave Site");
    expect((await assign("dave", agent, "site")).status).toBe(202);
    expect(await notices(agent)).toEqual([
      notice("sam", "proposal_received", { roster: "site", email: true }),
    ]);
    expect((await sitePut("sam", agent, { state: "active" })).status).toBe(200);
    expect((await notices(agent)).at(-1)).toEqual(
      notice("dave", "proposal_approved", { team: "marketing", roster: "site", email: true }),
    );
    expect(await deliverNotificationEmails(deps, marketing)).toBe(1);
    expect(mailer.sent.at(-1)).toMatchObject({
      to: "dave@notices.test",
      subject: "Approved: Dave Site is on the Site roster",
    });
    // The site admin suspends it site-wide: the owner hears, in-app.
    expect((await sitePut("sam", agent, { state: "suspended" })).status).toBe(200);
    expect((await notices(agent)).at(-1)).toEqual(
      notice("dave", "suspended", { team: "marketing", roster: "site" }),
    );
  });

  it("a team roster's notice never reaches an owner outside that Workspace", async () => {
    const agent = await personal("dave", "Dave Lent");
    expect((await assign("dave", agent, "site")).status).toBe(202);
    expect((await sitePut("sam", agent, { state: "active" })).status).toBe(200);
    await sql(`DELETE FROM notifications`);
    // A Finance contributor adds Dave's site agent to Finance by reference; Finance's admin then
    // suspends and removes it there. Dave is not in Finance: no notice, anywhere.
    expect((await assign("bob", agent, "team")).status).toBe(201);
    expect((await teamPut("alice", agent, { state: "suspended" })).status).toBe(200);
    expect((await teamPut("alice", agent, { state: "removed" })).status).toBe(200);
    expect(await notices(agent)).toEqual([]);
  });
});
