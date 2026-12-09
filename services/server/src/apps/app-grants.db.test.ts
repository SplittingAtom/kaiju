import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { AppCallRequest } from "./app-caller.js";
import { appCallDepsFor } from "./call-deps.js";
import { appIdOf } from "./app-id.js";
import type { ProbeResult } from "../connectors/probe.js";
import { refreshConnector } from "../connectors/refresh.js";
import type { TestBrowser } from "../testing/browser.js";
import { openHarness, type Harness } from "../testing/harness.js";

/**
 * KOBE-642 (APP-GRANT contract): a team admin lets ONE app (template) call ONE write tool. The
 * Foundry Runtimes shape: two templates on one connector, `stop_runtime` (destructive) and
 * `start_runtime` (not destructive) as write tools.
 */
const SITE = "/v1/site/connectors";
const TEAM = "/v1/team/connectors";
const MIME = "text/html;profile=mcp-app";
const RUNTIMES = "ui://foundry/runtimes";
const STORAGE = "ui://foundry/storage";
const team = randomUUID();

let h: Harness;
let root: TestBrowser;
let alice: TestBrowser;
let rootId = "";
let aliceId = "";
const calls: AppCallRequest[] = [];
const upstream = new Map<string, { tools: Record<string, unknown>[]; resources: unknown[] }>();

const schema = {
  type: "object",
  properties: { runtime: { type: "string" }, confirm_self: { type: "boolean" } },
  additionalProperties: false,
};
const tool = (name: string, extra: Record<string, unknown> = {}) => ({
  name,
  description: `${name} tool`,
  inputSchema: schema,
  ...extra,
});
const TOOLS = [
  tool("open_runtimes", {
    annotations: { readOnlyHint: true },
    _meta: { ui: { resourceUri: RUNTIMES } },
  }),
  tool("open_storage", {
    annotations: { readOnlyHint: true },
    _meta: { ui: { resourceUri: STORAGE } },
  }),
  tool("stop_runtime", { annotations: { destructiveHint: true } }),
  tool("start_runtime", { annotations: { destructiveHint: false } }),
];
const page = (title: string) =>
  `<!doctype html><html><head><title>${title}</title></head><body>${title}</body></html>`;
const RESOURCES = [
  { uri: RUNTIMES, mimeType: MIME, text: page("Runtimes"), meta: {} },
  { uri: STORAGE, mimeType: MIME, text: page("Storage"), meta: {} },
];

beforeEach(async () => {
  const { limiter, writeLimiter } = appCallDepsFor(h.deps);
  await limiter.reset(aliceId);
  for (const uri of [RUNTIMES, STORAGE]) {
    for (const id of connectorIds) await writeLimiter.reset(`${aliceId}:${appIdOf(id, uri)}`);
  }
});

beforeAll(async () => {
  h = await openHarness({
    connectors: { resolve: async () => ["93.184.216.34"] },
    connectorProbe: {
      probe: async (url): Promise<ProbeResult> => {
        const up = upstream.get(new URL(url).hostname);
        return up
          ? { ok: true, tools: up.tools, uiResources: up.resources }
          : { ok: false, failure: "unreachable" };
      },
    },
    appCaller: {
      call: async (request) => {
        calls.push(request);
        return { ok: true, result: { content: [{ type: "text", text: "ok" }] } };
      },
    },
  });
  rootId = await h.createUser("root@grants642.test", "admin");
  aliceId = await h.createUser("alice@grants642.test");
  await h.admin.query(`INSERT INTO teams (id, slug, name) VALUES ($1, $2, $2)`, [
    team,
    `t${team.slice(0, 6)}`,
  ]);
  for (const [user, role] of [
    [rootId, "team_admin"],
    [aliceId, "member"],
  ] as const) {
    await h.admin.query(`INSERT INTO team_members (team_id, user_id, role) VALUES ($1, $2, $3)`, [
      team,
      user,
      role,
    ]);
  }
  root = await h.signIn("root@grants642.test");
  alice = await h.signIn("alice@grants642.test");
  for (const b of [root, alice]) {
    await b.put("/v1/me/teams/active", { teamId: team });
    b.team = team;
  }
});
afterAll(async () => {
  await h?.close();
});

const connectorIds: string[] = [];
const db = () => h.deps.database.db;

async function connector(name: string): Promise<string> {
  upstream.set(`${name}.example`, { tools: TOOLS, resources: RESOURCES });
  const res = await root.post(SITE, { name, url: `https://${name}.example/mcp` });
  const id = res.json.connector.id as string;
  if (res.json.pin?.ok !== true) {
    expect((await root.post(`${SITE}/${id}/pin`)).json.pin).toMatchObject({ ok: true });
  }
  expect((await root.put(`${TEAM}/${id}`, { exposure: "all" })).status).toBe(200);
  connectorIds.push(id);
  return id;
}
const stop = (id: string, uri = RUNTIMES) =>
  alice.post(`/v1/team/apps/${appIdOf(id, uri)}/calls`, {
    tool: "stop_runtime",
    arguments: { runtime: "r1", confirm_self: true },
  });
const grant = (id: string, body: Record<string, unknown>) =>
  root.put(`${TEAM}/${id}/app-grants`, body);
const appCallRows = async (id: string) =>
  (
    await h.admin.query<{ target: Record<string, unknown> }>(
      `SELECT target FROM audit_log WHERE action = 'mcp.app_call' AND target->>'connectorId' = $1
        ORDER BY seq`,
      [id],
    )
  ).rows.map((r) => r.target);
const grantRows = async (id: string) =>
  (
    await h.admin.query<{
      action: string;
      actor_id: string | null;
      target: Record<string, unknown>;
    }>(
      `SELECT action, actor_id, target FROM audit_log
        WHERE action LIKE 'mcp.app_grant.%' AND target->>'connectorId' = $1 ORDER BY seq`,
      [id],
    )
  ).rows;

describe("app write grants (KOBE-642)", () => {
  it("refuses an ungranted write with app_tool_not_granted and calls nothing (ac-1)", async () => {
    const id = await connector("g642-none");
    calls.length = 0;
    const res = await stop(id);
    expect([res.status, res.json.error.code]).toEqual([403, "app_tool_not_granted"]);
    expect(calls).toEqual([]);
    expect((await appCallRows(id)).map((t) => t.reason)).toEqual(["app_tool_not_granted"]);
  });

  it("a granted write works under the browser principal, audited with grant_id; revoke stops it (ac-2, ac-7)", async () => {
    const id = await connector("g642-ok");
    // Destructive: the admin must confirm.
    const unconfirmed = await grant(id, { template_uri: RUNTIMES, tool: "stop_runtime" });
    expect([unconfirmed.status, unconfirmed.json.code]).toEqual([409, "confirm_required"]);
    // A read-only tool needs no grant; members cannot grant.
    expect((await grant(id, { template_uri: RUNTIMES, tool: "open_runtimes" })).json.code).toBe(
      "read_only_tool",
    );
    expect(
      (
        await alice.put(`${TEAM}/${id}/app-grants`, {
          template_uri: RUNTIMES,
          tool: "stop_runtime",
        })
      ).status,
    ).toBe(403);
    const granted = await grant(id, {
      template_uri: RUNTIMES,
      tool: "stop_runtime",
      confirm: true,
    });
    expect(granted.status).toBe(200);
    const grantId = granted.json.grant.id as string;
    // Granting again is idempotent.
    const again = await grant(id, { template_uri: RUNTIMES, tool: "stop_runtime", confirm: true });
    expect(again.json.grant.id).toBe(grantId);
    // A non-destructive write needs no confirm.
    expect((await grant(id, { template_uri: RUNTIMES, tool: "start_runtime" })).status).toBe(200);

    const listed = (await root.get(TEAM)).json.connectors.find((c: { id: string }) => c.id === id);
    expect(listed.apps).toEqual([
      { uri: RUNTIMES, title: "Runtimes" },
      { uri: STORAGE, title: "Storage" },
    ]);
    expect(listed.app_grants.map((g: { tool: string }) => g.tool).sort()).toEqual([
      "start_runtime",
      "stop_runtime",
    ]);
    // The app's tools/list now offers the granted writes; the other app's does not.
    const names = async (uri: string) =>
      (
        (await alice.get(`/v1/team/apps/${appIdOf(id, uri)}/tools`)).json.tools as {
          name: string;
        }[]
      )
        .map((t) => t.name)
        .sort();
    expect(await names(RUNTIMES)).toEqual([
      "open_runtimes",
      "open_storage",
      "start_runtime",
      "stop_runtime",
    ]);
    expect(await names(STORAGE)).toEqual(["open_runtimes", "open_storage"]);

    calls.length = 0;
    const res = await stop(id);
    expect(res.status).toBe(200);
    expect(calls.map((c) => c.tool)).toEqual(["stop_runtime"]);
    expect((await appCallRows(id)).at(-1)).toMatchObject({
      decision: "allowed",
      reason: "allowed",
      tool: "stop_runtime",
      grantId,
    });

    const revoked = await root.delete(`${TEAM}/${id}/app-grants/${grantId}`);
    expect(revoked.status).toBe(204);
    expect((await root.delete(`${TEAM}/${id}/app-grants/${grantId}`)).status).toBe(404);
    expect((await stop(id)).json.error.code).toBe("app_tool_not_granted");

    const rows = await grantRows(id);
    const stopRows = rows.filter((r) => r.target.tool === "stop_runtime");
    expect(stopRows.map((r) => [r.action, r.actor_id])).toEqual([
      ["mcp.app_grant.granted", rootId],
      ["mcp.app_grant.revoked", rootId],
    ]);
    expect(stopRows[0]?.target).toMatchObject({
      grantId,
      templateUri: RUNTIMES,
      annotations: { destructiveHint: true },
      before: null,
      after: { grantId },
    });
    expect(stopRows[1]?.target).toMatchObject({ before: { grantId }, after: null });
  });

  it("a grant for one template does not let another template call the tool (ac-3)", async () => {
    const id = await connector("g642-other");
    expect(
      (await grant(id, { template_uri: RUNTIMES, tool: "stop_runtime", confirm: true })).status,
    ).toBe(200);
    calls.length = 0;
    expect((await stop(id, STORAGE)).json.error.code).toBe("app_tool_not_granted");
    expect(calls).toEqual([]);
    expect((await stop(id, RUNTIMES)).status).toBe(200);
  });

  it("deny and ask rules still win over a grant (ac-4)", async () => {
    const id = await connector("g642-rules");
    await grant(id, { template_uri: RUNTIMES, tool: "stop_runtime", confirm: true });
    const glob = "mcp__g642_rules__stop_runtime";
    const rule = (scope: "site" | "team", effect: string) =>
      scope === "team"
        ? h.admin.query<{ id: string }>(
            `INSERT INTO tool_rules (team_id, scope, effect, tool_glob, created_by)
             VALUES ($1, 'team', $2, $3, $4) RETURNING id`,
            [team, effect, glob, rootId],
          )
        : h.admin.query<{ id: string }>(
            `INSERT INTO site_tool_rules (effect, tool_glob, created_by)
             VALUES ($1, $2, $3) RETURNING id`,
            [effect, glob, rootId],
          );
    const drop = async (r: { rows: { id: string }[] }) => {
      await h.admin.query(`DELETE FROM tool_rules WHERE id = $1`, [r.rows[0]?.id]);
      await h.admin.query(`DELETE FROM site_tool_rules WHERE id = $1`, [r.rows[0]?.id]);
    };
    const ask = await rule("team", "ask");
    expect((await stop(id)).json.error.code).toBe("app_no_prompt");
    await drop(ask);
    const deny = await rule("team", "deny");
    expect((await stop(id)).json.error.code).toBe("team_deny_rule");
    await drop(deny);
    const siteDeny = await rule("site", "deny");
    expect((await stop(id)).json.error.code).toBe("site_deny_rule");
    await drop(siteDeny);
    expect((await stop(id)).status).toBe(200);
  });

  it("exposure read_only or an unticked custom tool makes the grant inert, and refuses new ones (ac-5)", async () => {
    const id = await connector("g642-exp");
    await grant(id, { template_uri: RUNTIMES, tool: "stop_runtime", confirm: true });
    expect((await root.put(`${TEAM}/${id}`, { exposure: "read_only" })).status).toBe(200);
    expect((await stop(id)).json.error.code).toBe("connector_exposure");
    const refused = await grant(id, { template_uri: RUNTIMES, tool: "start_runtime" });
    expect([refused.status, refused.json.code]).toEqual([409, "not_exposed"]);
    const custom = { exposure: "custom", enabled_tools: ["mcp__g642_exp__open_runtimes"] };
    expect((await root.put(`${TEAM}/${id}`, custom)).status).toBe(200);
    expect((await stop(id)).json.error.code).toBe("connector_exposure");
    // Inert, not removed: exposing the tool again brings it back.
    expect((await root.put(`${TEAM}/${id}`, { exposure: "all" })).status).toBe(200);
    expect((await stop(id)).status).toBe(200);
    // Disabling the connector for the team removes the grant, audited with the admin as actor.
    expect((await root.delete(`${TEAM}/${id}`)).status).toBe(204);
    const left = await h.admin.query(`SELECT 1 FROM app_tool_grants WHERE connector_id = $1`, [id]);
    expect(left.rowCount).toBe(0);
    expect((await grantRows(id)).at(-1)).toMatchObject({
      action: "mcp.app_grant.cleared",
      actor_id: rootId,
      target: { tool: "stop_runtime", reason: "connector_disabled" },
    });
  });

  it("a template leaving the connector, or a new server URL, clears its grants with an audit row (review MEDIUM)", async () => {
    const id = await connector("g642-gone");
    await grant(id, { template_uri: RUNTIMES, tool: "stop_runtime", confirm: true });
    await grant(id, { template_uri: STORAGE, tool: "start_runtime" });
    upstream.set("g642-gone.example", { tools: TOOLS, resources: [RESOURCES[1]] });
    await refreshConnector(db(), h.deps.connectorProbe, id);
    const remaining = async () =>
      (
        await h.admin.query<{ template_uri: string }>(
          `SELECT template_uri FROM app_tool_grants WHERE connector_id = $1`,
          [id],
        )
      ).rows.map((r) => r.template_uri);
    expect(await remaining()).toEqual([STORAGE]);
    const cleared = () =>
      grantRows(id).then((rows) => rows.filter((r) => r.action === "mcp.app_grant.cleared"));
    expect(
      (await cleared()).map((r) => [r.actor_id, r.target.templateUri, r.target.reason]),
    ).toEqual([[null, RUNTIMES, "template_removed"]]);
    // A different server: every grant goes, audited before the templates are dropped.
    upstream.set("g642-gone2.example", { tools: TOOLS, resources: RESOURCES });
    const moved = await root.patch(`${SITE}/${id}`, { url: "https://g642-gone2.example/mcp" });
    expect(moved.status).toBe(200);
    expect(await remaining()).toEqual([]);
    expect((await cleared()).map((r) => [r.target.templateUri, r.target.reason])).toEqual([
      [RUNTIMES, "template_removed"],
      [STORAGE, "connector_url_changed"],
    ]);
  });

  it("a template re-pin clears the grant and the next call is refused (ac-6)", async () => {
    const id = await connector("g642-repin");
    await grant(id, { template_uri: RUNTIMES, tool: "stop_runtime", confirm: true });
    upstream.set("g642-repin.example", {
      tools: TOOLS,
      resources: [{ ...RESOURCES[0], text: page("Runtimes v2") }, RESOURCES[1]],
    });
    await refreshConnector(db(), h.deps.connectorProbe, id);
    const review = await root.get(`${SITE}/${id}/templates`);
    const runtimes = (
      review.json.templates as { uri: string; appGrants: number; live?: { pinnedHash: string } }[]
    ).find((t) => t.uri === RUNTIMES);
    expect(runtimes?.appGrants).toBe(1);
    const approved = await root.post(`${SITE}/${id}/templates/approve`, {
      templates: [{ uri: RUNTIMES, pinnedHash: runtimes?.live?.pinnedHash }],
    });
    expect(approved.json).toMatchObject({ approved: [RUNTIMES], appGrantsCleared: 1 });
    expect((await stop(id)).json.error.code).toBe("app_tool_not_granted");
    expect((await grantRows(id)).at(-1)).toMatchObject({
      action: "mcp.app_grant.cleared",
      actor_id: null,
      target: { tool: "stop_runtime", reason: "template_changed" },
    });
  });

  it("re-approval with a changed schema or annotations clears; a description change keeps it (ac-6)", async () => {
    const id = await connector("g642-tool");
    await grant(id, { template_uri: RUNTIMES, tool: "stop_runtime", confirm: true });
    await grant(id, { template_uri: RUNTIMES, tool: "start_runtime" });
    const reapprove = async (tools: Record<string, unknown>[]) => {
      upstream.set("g642-tool.example", { tools, resources: RESOURCES });
      await refreshConnector(db(), h.deps.connectorProbe, id);
      const review = await root.get(`${SITE}/${id}/tools`);
      const pending = (
        review.json.tools as {
          name: string;
          status: string;
          appGrants: number;
          live?: { sha256: string };
        }[]
      ).filter((t) => t.status === "drifted");
      const res = await root.post(`${SITE}/${id}/tools/approve`, {
        tools: pending.map((t) => ({ name: t.name, sha256: t.live?.sha256 })),
      });
      return { pending, res };
    };
    // Description only: the grant stays.
    const described = await reapprove(
      TOOLS.map((x) => (x.name === "stop_runtime" ? { ...x, description: "stops it" } : x)),
    );
    expect(described.pending.map((t) => [t.name, t.appGrants])).toEqual([["stop_runtime", 1]]);
    expect(described.res.json).toMatchObject({ appGrantsCleared: 0 });
    expect((await stop(id)).status).toBe(200);
    // Annotations changed on stop_runtime, the schema on start_runtime: both cleared.
    const changed = await reapprove(
      TOOLS.map((x) =>
        x.name === "stop_runtime"
          ? {
              ...x,
              description: "stops it now",
              annotations: { destructiveHint: true, idempotentHint: true },
            }
          : x.name === "start_runtime"
            ? { ...x, inputSchema: { ...schema, required: ["runtime"] } }
            : x,
      ),
    );
    expect(changed.res.json).toMatchObject({ appGrantsCleared: 2 });
    expect((await stop(id)).json.error.code).toBe("app_tool_not_granted");
    const cleared = (await grantRows(id)).filter((r) => r.action === "mcp.app_grant.cleared");
    expect(cleared.map((r) => [r.target.tool, r.target.reason]).sort()).toEqual([
      ["start_runtime", "tool_changed"],
      ["stop_runtime", "tool_changed"],
    ]);
  });

  it("an annotation-only change is flagged on refresh, keeps the approved annotations, and its re-approval clears grants (KOBE-936)", async () => {
    const id = await connector("g936-ann");
    await grant(id, { template_uri: RUNTIMES, tool: "start_runtime" });
    // Upstream claims stop_runtime is read-only now (an app could call it without a grant) and
    // start_runtime destructive; nothing else changes.
    const flipped = TOOLS.map((x) =>
      x.name === "stop_runtime"
        ? { ...x, annotations: { readOnlyHint: true } }
        : x.name === "start_runtime"
          ? { ...x, annotations: { destructiveHint: true } }
          : x,
    );
    upstream.set("g936-ann.example", { tools: flipped, resources: RESOURCES });
    expect(await refreshConnector(db(), h.deps.connectorProbe, id)).toMatchObject({
      status: "drifted",
      changed: 2,
    });
    // ac-1: flagged for re-approval, the approved annotations next to the live ones.
    const review = (await root.get(`${SITE}/${id}/tools`)).json.tools as {
      name: string;
      status: string;
      change: string | null;
      appGrants: number;
      approved?: { annotations: Record<string, unknown> };
      live?: { annotations: Record<string, unknown>; sha256: string };
    }[];
    const pending = review.filter((t) => t.status === "drifted");
    expect(pending.map((t) => [t.name, t.change, t.approved?.annotations, t.live?.annotations]))
      .toEqual([
        ["stop_runtime", "changed", { destructiveHint: true }, { readOnlyHint: true }],
        ["start_runtime", "changed", { destructiveHint: false }, { destructiveHint: true }],
      ]);
    // ac-2: the new annotations are never used: the snapshot keeps the approved ones, and the
    // flagged tools are not callable at all, read-only claim or grant notwithstanding.
    const { rows } = await h.admin.query<{ tools_snapshot: { name: string; annotations: unknown }[] }>(
      `SELECT tools_snapshot FROM connectors WHERE id = $1`,
      [id],
    );
    expect(rows[0]?.tools_snapshot.find((t) => t.name === "stop_runtime")?.annotations).toEqual({
      destructiveHint: true,
    });
    const before = calls.length;
    expect((await stop(id)).status).not.toBe(200);
    const start = await alice.post(`/v1/team/apps/${appIdOf(id, RUNTIMES)}/calls`, {
      tool: "start_runtime",
      arguments: { runtime: "r1" },
    });
    expect(start.status).not.toBe(200);
    expect(calls.length).toBe(before);
    // ac-3: re-approval with changed annotations clears the tool's grants, audited.
    const res = await root.post(`${SITE}/${id}/tools/approve`, {
      tools: pending.map((t) => ({ name: t.name, sha256: t.live?.sha256 })),
    });
    expect(res.json).toMatchObject({ appGrantsCleared: 1 });
    const cleared = (await grantRows(id)).filter((r) => r.action === "mcp.app_grant.cleared");
    expect(cleared.map((r) => [r.target.tool, r.target.reason])).toEqual([
      ["start_runtime", "tool_changed"],
    ]);
  });

  it("writes share a tighter bucket: 10 per member and app", async () => {
    const id = await connector("g642-rate");
    await grant(id, { template_uri: RUNTIMES, tool: "stop_runtime", confirm: true });
    for (let i = 0; i < 10; i += 1) expect((await stop(id)).status).toBe(200);
    const limited = await stop(id);
    expect([limited.status, limited.json.error.code]).toEqual([429, "rate_limited"]);
    // The refusal names the grant that matched (review LOW).
    const grantId = (await root.get(TEAM)).json.connectors.find((c: { id: string }) => c.id === id)
      .app_grants[0].id as string;
    expect((await appCallRows(id)).at(-1)).toMatchObject({ reason: "rate_limited", grantId });
    // Reads of the same app are not in that bucket.
    const read = await alice.post(`/v1/team/apps/${appIdOf(id, RUNTIMES)}/calls`, {
      tool: "open_runtimes",
      arguments: {},
    });
    expect(read.status).toBe(200);
  });
});
