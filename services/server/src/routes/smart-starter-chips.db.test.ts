import { randomUUID } from "node:crypto";
import { smartStarterChipsSchema, type SmartStarterChip } from "@kaiju/protocol";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { TestBrowser } from "../testing/browser.js";
import { openHarness, type Harness } from "../testing/harness.js";
import { pinnedTool } from "../testing/mcp-fixtures.js";

/**
 * KOBE-895 (Smart Starters SS-C, spec docs/specs/smart-starters.md SS3, SSD4, SSD5):
 * `GET /v1/team/smart-starters/chips` serves the caller's chips: nothing while the Site forbids
 * the feature or the Workspace has it off; at most 4, an admin's pinned starters first, hidden
 * suggestions never; resource chips only for what this viewer can open right now.
 */
let h: Harness;
let as: { admin: TestBrowser; member: TestBrowser; keyed: TestBrowser; other: TestBrowser };
const team = randomUUID();
const otherTeam = randomUUID();
let adminId = "";
let keyedId = "";
const CHIPS = "/v1/team/smart-starters/chips";

const q = (text: string, params: readonly unknown[] = []) => h.admin.query(text, [...params]);

async function inTeam(teamId: string, email: string, role: string): Promise<string> {
  const id = await h.createUser(email);
  await q(`INSERT INTO team_members (team_id, user_id, role) VALUES ($1, $2, $3)`, [
    teamId,
    id,
    role,
  ]);
  return id;
}

async function signInTo(email: string, teamId: string): Promise<TestBrowser> {
  const b = await h.signIn(email);
  expect((await b.put("/v1/me/teams/active", { teamId })).status).toBe(200);
  b.team = teamId;
  return b;
}

async function chips(b: TestBrowser): Promise<SmartStarterChip[]> {
  const res = await b.get(CHIPS);
  expect(res.status, JSON.stringify(res.json)).toBe(200);
  return smartStarterChipsSchema.parse(res.json).chips;
}

const labels = async (b: TestBrowser) => (await chips(b)).map((c) => c.label);

async function starter(
  label: string,
  opts: { members?: number; pinned?: boolean; hidden?: boolean; admin?: boolean } = {},
) {
  if (opts.admin) {
    await q(
      `INSERT INTO smart_starters (team_id, origin, label, prompt, pinned, created_by)
       VALUES ($1, 'admin', $2, $3, true, $4)`,
      [team, label, `${label}, please.`, adminId],
    );
    return;
  }
  await q(
    `INSERT INTO smart_starters (team_id, origin, label, prompt, member_count, generated_at, pinned,
                                 hidden_at, hidden_by)
     VALUES ($1, 'generated', $2, $3, $4, now(), $5, $6, $7)`,
    [
      team,
      label,
      `${label}, please.`,
      opts.members ?? 3,
      opts.pinned ?? false,
      opts.hidden ? new Date().toISOString() : null,
      opts.hidden ? adminId : null,
    ],
  );
}

async function resource(
  r: { kind: string; project?: string; path?: string; connector?: string; item?: string },
  members: number,
) {
  await q(
    `INSERT INTO smart_starter_resources
       (team_id, kind, project_id, path, connector_id, item, use_count, member_count, last_used_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $7, now())`,
    [team, r.kind, r.project ?? null, r.path ?? null, r.connector ?? null, r.item ?? null, members],
  );
}

async function project(name: string, archived = false): Promise<string> {
  const res = await q(
    `INSERT INTO projects (team_id, slug, name, created_by, archived_at)
     VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [
      team,
      `p-${randomUUID().slice(0, 8)}`,
      name,
      adminId,
      archived ? new Date().toISOString() : null,
    ],
  );
  return String(res.rows[0]?.id);
}

async function projectFile(projectId: string, path: string) {
  await q(
    `INSERT INTO project_files (team_id, project_id, path, size_bytes, sha256, mime_type, blob_ref,
                                added_by)
     VALUES ($1, $2, $3, 1, $4, 'text/markdown', 'blob', $5)`,
    [team, projectId, path, "a".repeat(64), adminId],
  );
}

async function connector(
  name: string,
  opts: { enabled: boolean; authKind?: "none" | "api_key" },
): Promise<string> {
  const tools = [
    pinnedTool(name, { name: "search_accounts", readOnly: true }),
    pinnedTool(name, { name: "delete_account", destructive: true }),
  ];
  const res = await q(
    `INSERT INTO connectors (name, url, tools_snapshot, auth_kind)
     VALUES ($1, 'https://crm.example.test/mcp', $2, $3) RETURNING id`,
    [name, JSON.stringify(tools), opts.authKind ?? "none"],
  );
  const id = String(res.rows[0]?.id);
  if (opts.enabled) {
    await q(`INSERT INTO team_connectors (team_id, connector_id, enabled_by) VALUES ($1, $2, $3)`, [
      team,
      id,
      adminId,
    ]);
  }
  return id;
}

beforeAll(async () => {
  h = await openHarness();
  for (const [id, slug] of [
    [team, "chips-team"],
    [otherTeam, "chips-other"],
  ] as const) {
    await q(`INSERT INTO teams (id, slug, name) VALUES ($1, $2, 'T')`, [id, slug]);
  }
  adminId = await inTeam(team, "admin@chips.test", "team_admin");
  await inTeam(team, "member@chips.test", "member");
  keyedId = await inTeam(team, "keyed@chips.test", "member");
  await inTeam(otherTeam, "other@chips.test", "member");
  as = {
    admin: await signInTo("admin@chips.test", team),
    member: await signInTo("member@chips.test", team),
    keyed: await signInTo("keyed@chips.test", team),
    other: await signInTo("other@chips.test", otherTeam),
  };
  expect((await as.admin.put("/v1/team/smart-starters", { enabled: true })).status).toBe(200);
}, 120_000);

afterAll(() => h?.close());

beforeEach(async () => {
  await q(`DELETE FROM smart_starters`);
  await q(`DELETE FROM smart_starter_resources`);
});

describe("Smart Starter chips: when they are served (ac-1, SS2)", () => {
  it("serves nothing while the Workspace has them off or the Site forbids them", async () => {
    await starter("Summarise sales");
    expect(await labels(as.member)).toEqual(["Summarise sales"]);
    // Another Workspace (off, and not this team's rows) gets nothing.
    expect(await labels(as.other)).toEqual([]);

    await q(`UPDATE teams SET settings = settings - 'smart_starters_enabled' WHERE id = $1`, [
      team,
    ]);
    expect(await labels(as.member)).toEqual([]);
    await q(
      `UPDATE teams SET settings = settings || '{"smart_starters_enabled": true}' WHERE id = $1`,
      [team],
    );

    await q(`INSERT INTO site_settings (key, value) VALUES ('smart_starters.allowed', 'false')`);
    expect(await labels(as.member)).toEqual([]);
    await q(`DELETE FROM site_settings WHERE key = 'smart_starters.allowed'`);
    expect(await labels(as.member)).toEqual(["Summarise sales"]);
  });

  it("refuses a signed-out caller", async () => {
    expect((await h.browser().get(CHIPS)).status).toBe(401);
  });
});

describe("Smart Starter chips: popular requests (SSD4, SSD5)", () => {
  it("shows at most 4: pinned first, hidden never, then requests and resources in turn", async () => {
    await starter("Churn by month", { members: 3 });
    await starter("Summarise sales", { members: 7 });
    await starter("Hidden topic", { members: 9, hidden: true });
    await starter("Pinned by admin", { members: 3, pinned: true });
    await starter("Read the handbook", { admin: true });
    await starter("Forecast revenue", { members: 4 });
    const plan = await project("Plan");
    await resource({ kind: "project", project: plan }, 5);

    const got = await chips(as.member);
    expect(got.map((c) => [c.kind, c.label])).toEqual([
      ["request", "Read the handbook"],
      ["request", "Pinned by admin"],
      ["request", "Summarise sales"],
      ["project", "Ask about Plan"],
    ]);
    expect(got[1]?.prompt).toBe("Pinned by admin, please.");
    expect(got.map((c) => c.label)).not.toContain("Hidden topic");
  });
});

describe("Smart Starter chips: resources only for what the viewer can open (ac-2, SS3)", () => {
  it("drops archived projects, removed files, and connectors the viewer cannot use", async () => {
    const plan = await project("Plan");
    const old = await project("Old plans", true);
    await projectFile(plan, "docs/q4.md");
    const open = await connector(`crm-${randomUUID().slice(0, 6)}`, { enabled: true });
    const off = await connector(`off-${randomUUID().slice(0, 6)}`, { enabled: false });
    const keyed = await connector(`keyed-${randomUUID().slice(0, 6)}`, {
      enabled: true,
      authKind: "api_key",
    });
    // Only the keyed member has their own key for the keyed connector.
    await q(
      `INSERT INTO connector_grants (team_id, user_id, connector_id, kind, sealed, key_id, hint)
       VALUES ($1, $2, $3, 'api_key', 'e1.k.sealed', 'k', '')`,
      [team, keyedId, keyed],
    );
    // The ones the viewer cannot open rank highest, so only filtering keeps them out.
    await resource({ kind: "project", project: old }, 20);
    await resource({ kind: "project_file", project: plan, path: "docs/removed.md" }, 19);
    await resource({ kind: "connector", connector: off }, 18);
    await resource({ kind: "connector", connector: keyed }, 17);
    await resource({ kind: "connector", connector: open, item: "delete_account" }, 16);
    await resource({ kind: "project", project: plan }, 9);
    await resource({ kind: "project_file", project: plan, path: "docs/q4.md" }, 8);
    await resource({ kind: "connector", connector: open }, 7);
    await resource({ kind: "connector", connector: open, item: "search_accounts" }, 6);

    const got = await chips(as.member);
    expect(got.map((c) => c.kind)).toEqual(["project", "project_file", "connector", "connector"]);
    const text = JSON.stringify(got);
    for (const hidden of ["Old plans", "removed.md", "off-", "keyed-", "delete_account"]) {
      expect(text, hidden).not.toContain(hidden);
    }
    expect(got[1]).toMatchObject({ label: "Review q4.md" });
    expect(got[1]?.prompt).toContain("docs/q4.md");
    expect(got[3]?.label).toContain("search_accounts");

    // The member with their own key sees the keyed connector (ranked above the rest).
    const keyedChips = await chips(as.keyed);
    expect(keyedChips[0]?.label).toContain("keyed-");
    expect(JSON.stringify(keyedChips)).not.toContain("Old plans");
  });

  it("never holds a member's own file: a resource outside a project cannot be stored", async () => {
    // My files are personal: the table only takes files of a project (by project and path).
    await expect(
      q(
        `INSERT INTO smart_starter_resources
           (team_id, kind, path, use_count, member_count, last_used_at)
         VALUES ($1, 'project_file', 'notes/private.md', 3, 3, now())`,
        [team],
      ),
    ).rejects.toThrow(/smart_starter_resources_ref/);
    expect(await labels(as.member)).toEqual([]);
  });
});
