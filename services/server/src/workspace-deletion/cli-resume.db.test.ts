import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { TestBrowser } from "../testing/browser.js";
import { openHarness, PUBLIC_URL, type Harness } from "../testing/harness.js";
import { halt, initialProgress } from "./progress.js";

/**
 * KOBE-797 (DW-10, spec delete-workspace §5.15, Q10): `kaiju workspace deletion-status` and
 * `deletion-resume` against the real API. The CLI's own modules (`packages/cli/src`) are loaded by
 * path and pointed at the app, so this checks what the CLI sends goes through the same session,
 * CSRF, permission and `teams` guard path as the Site console's Confirm deletion, and that the
 * approval rule (owner only) refuses a Site admin there.
 */

type Fetch = (url: string, init: RequestInit) => Promise<Response>;
interface SiteApi {
  get(path: string): Promise<unknown>;
  post(path: string, body?: unknown): Promise<unknown>;
}
interface CliStatus {
  readonly slug: string;
  readonly state: string;
  readonly halted: string | null;
  readonly failures: number;
  readonly lastError: { readonly step: string; readonly message: string } | null;
}
interface Cli {
  siteApi(settings: { url: string; sessionToken: string }, fetchImpl: Fetch): SiteApi;
  deletionStatus(api: SiteApi, target?: string): Promise<CliStatus[]>;
  resumeDeletion(api: SiteApi, target: string): Promise<CliStatus>;
}

async function loadCli(): Promise<Cli> {
  const dir = new URL("../../../../packages/cli/src/", import.meta.url);
  const api = (await import(fileURLToPath(new URL("site-api.ts", dir)))) as Pick<Cli, "siteApi">;
  const wd = (await import(fileURLToPath(new URL("workspace-deletion.ts", dir)))) as Omit<
    Cli,
    "siteApi"
  >;
  return {
    siteApi: api.siteApi,
    deletionStatus: wd.deletionStatus,
    resumeDeletion: wd.resumeDeletion,
  };
}

let h: Harness;
let cli: Cli;
const ids: Record<string, string> = {};
let as: { owner: TestBrowser; admin: TestBrowser; member: TestBrowser };
let going = "";

/** The CLI as the person signed in on `b`: their session cookie value, the app as the network. */
function cliAs(b: TestBrowser): SiteApi {
  const token = b.cookies.get("better-auth.session_token");
  if (!token) throw new Error("not signed in");
  return cli.siteApi({ url: PUBLIC_URL, sessionToken: token }, (url, init) =>
    Promise.resolve(h.app.request(url, init)),
  );
}

async function asReplica(text: string, params: unknown[]): Promise<void> {
  await h.admin.query(`SET session_replication_role = replica`);
  try {
    await h.admin.query(text, params);
  } finally {
    await h.admin.query(`SET session_replication_role = origin`);
  }
}

/** A deletion halted after 10 failures, under `rule`. */
async function haltedDeletion(rule: "two_admins" | "owner_only"): Promise<void> {
  const progress = {
    ...halt(initialProgress(), "failed", new Date(Date.now() - 60_000)),
    unit: "table:threads",
    failures: 10,
    rows: { memberships: 3, files: 7 },
    lastError: {
      step: "threads",
      code: "57014",
      message: "canceling statement due to statement timeout",
      at: new Date(Date.now() - 60_000).toISOString(),
    },
  };
  await asReplica(
    `UPDATE teams SET state = 'deleting', deletion_rule = $2,
            deletion_requested_by = $3, deletion_requested_at = now() - interval '31 days',
            deletion_reason = 'The project ended long ago.', deletion_approved_by = $3,
            deletion_approved_at = now() - interval '30 days', deletion_self_approved = true,
            delete_after = now() - interval '1 hour', deletion_started_at = now() - interval '1 hour',
            deletion_confirmed_by = NULL, deletion_confirmed_at = NULL, deletion_progress = $4
      WHERE id = $1`,
    [going, rule, ids.owner, JSON.stringify(progress)],
  );
}

async function resumedEvents(): Promise<number> {
  const { rows } = await h.admin.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM audit_log
      WHERE team_id = $1 AND action = 'governance.workspace_deletion.resumed'`,
    [going],
  );
  return rows[0]?.n ?? 0;
}

async function confirmedBy(): Promise<string | null> {
  const { rows } = await h.admin.query<{ by: string | null }>(
    `SELECT deletion_confirmed_by AS by FROM teams WHERE id = $1`,
    [going],
  );
  return rows[0]?.by ?? null;
}

beforeAll(async () => {
  h = await openHarness();
  cli = await loadCli();
  ids.owner = await h.createUser("owner@dw10.test", "owner");
  ids.admin = await h.createUser("admin@dw10.test", "admin");
  ids.member = await h.createUser("member@dw10.test");
  as = {
    owner: await h.signIn("owner@dw10.test"),
    admin: await h.signIn("admin@dw10.test"),
    member: await h.signIn("member@dw10.test"),
  };
  const res = await as.owner.post("/v1/site/teams", {
    slug: "cli-going",
    name: "Going",
    adminUserId: ids.member,
  });
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  going = res.json.team.id as string;
}, 120_000);

afterAll(() => h?.close());

describe("kaiju workspace deletion-status / deletion-resume through the API (KOBE-797)", () => {
  it("shows a halted deletion's state, step, counts and last error to a Site admin", async () => {
    await haltedDeletion("two_admins");
    const [status] = await cli.deletionStatus(cliAs(as.admin), "cli-going");
    expect(status).toMatchObject({
      slug: "cli-going",
      state: "deleting",
      halted: "failed",
      failures: 10,
      lastError: { step: "threads", message: "canceling statement due to statement timeout" },
      rows: { memberships: 3, files: 7 },
    });
    // Listed without a slug too (it is not active).
    const all = await cli.deletionStatus(cliAs(as.admin));
    expect(all.map((s) => s.slug)).toContain("cli-going");
  });

  it("refuses a person without the Site permission, as the API does", async () => {
    await expect(cli.deletionStatus(cliAs(as.member), "cli-going")).rejects.toThrow(/403/);
    expect(await resumedEvents()).toBe(0);
  });

  it("under the owner-only rule, the guard refuses a Site admin's resume and lets the owner's through", async () => {
    await haltedDeletion("owner_only");
    await expect(cli.resumeDeletion(cliAs(as.admin), "cli-going")).rejects.toThrow(
      /\(403 not_allowed\)/,
    );
    expect(await confirmedBy()).toBeNull();
    expect(await resumedEvents()).toBe(0);

    await cli.resumeDeletion(cliAs(as.owner), "cli-going");
    expect(await confirmedBy()).toBe(ids.owner);
    expect(await resumedEvents()).toBe(1);
    const { rows } = await h.admin.query<{ actor_id: string | null; target: unknown }>(
      `SELECT actor_id, target FROM audit_log
        WHERE team_id = $1 AND action = 'governance.workspace_deletion.resumed'`,
      [going],
    );
    expect(rows[0]).toMatchObject({ actor_id: ids.owner, target: { confirmed: true } });
  });

  it("under the two-admin rule a Site admin resumes it", async () => {
    await haltedDeletion("two_admins");
    await cli.resumeDeletion(cliAs(as.admin), "cli-going");
    expect(await confirmedBy()).toBe(ids.admin);
  });

  it("sends nothing for a deletion that is not halted", async () => {
    await asReplica(`UPDATE teams SET deletion_progress = $2 WHERE id = $1`, [
      going,
      JSON.stringify(initialProgress()),
    ]);
    const before = await resumedEvents();
    await expect(cli.resumeDeletion(cliAs(as.admin), "cli-going")).rejects.toThrow(
      /Nothing to resume/,
    );
    expect(await resumedEvents()).toBe(before);
  });
});
