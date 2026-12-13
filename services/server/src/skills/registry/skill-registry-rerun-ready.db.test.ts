import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { BlobStore } from "../../retention/blobs.js";
import type { TestBrowser } from "../../testing/browser.js";
import { openHarness, type Harness } from "../../testing/harness.js";
import { rerunEvals } from "./rerun.js";

/**
 * KOBE-995: Re-run evals is explained before a reviewer clicks it. Creating the Registry
 * Workspace enables the Site judge and the default model named with it (that one the Workspace
 * default), and a later Site judge change enables the new judge there too (Chris 2026-12-12).
 * The review detail says why the caller can't re-run (`rerunBlocked`): not a member of the
 * Registry Workspace, or no default model enabled there; a re-run is refused the same way.
 */
let h: Harness;
const ids = { admin: "", other: "", author: "" };
const as = {} as Record<"admin" | "other", TestBrowser>;
const SETTINGS = "/v1/site/skills/registry/settings";
const TEAM = "/v1/site/skills/registry/team";
let registryTeam = "";
let versionId = "";

beforeAll(async () => {
  h = await openHarness();
  ids.admin = await h.createUser("admin@rerun-ready.test", "admin");
  ids.other = await h.createUser("other@rerun-ready.test", "admin");
  ids.author = await h.createUser("author@rerun-ready.test");
  await h.admin.query(
    `INSERT INTO model_providers (id, kind, name, api_key_enc, created_by)
     VALUES ('anthropic', 'anthropic', 'anthropic', 'v2.test.sealed-provider-key', $1)`,
    [ids.admin],
  );
  await h.admin.query(
    `INSERT INTO model_catalog (alias, provider_id, model, created_by)
     VALUES ('chat', 'anthropic', 'claude-chat', $1), ('judge', 'anthropic', 'claude-judge', $1),
            ('judge-2', 'anthropic', 'claude-judge-2', $1)`,
    [ids.admin],
  );
  as.admin = await h.signIn("admin@rerun-ready.test");
  as.other = await h.signIn("other@rerun-ready.test");
});

afterAll(async () => {
  await h?.close();
});

const models = async (teamId: string) =>
  (
    await h.admin.query<{ alias: string; is_default: boolean }>(
      `SELECT alias, is_default FROM team_models WHERE team_id = $1 ORDER BY alias`,
      [teamId],
    )
  ).rows;

/** A submitted Registry version by someone else (its package is never read here). */
async function submitted(): Promise<string> {
  const skill = await h.admin.query<{ id: string }>(
    `INSERT INTO registry_skills (name, summary) VALUES ('ready-report', 'Reports.') RETURNING id`,
  );
  const v = await h.admin.query<{ id: string }>(
    `INSERT INTO registry_versions (skill_id, semver, seq, runtime_hash, package_hash,
       runtime_storage_key, runtime_size_bytes, package_storage_key, manifest, provenance, source,
       scan, verdict, submitted_by)
     VALUES ($1, '0.1.0', 1, $2, $2, 'kaiju/none', 1, 'kaiju/none', '{}', '{}', '{}',
       '{"findings": []}', 'pass', $3)
     RETURNING id`,
    [skill.rows[0]?.id, "a".repeat(64), ids.author],
  );
  return v.rows[0]?.id as string;
}

describe("Re-run evals readiness (KOBE-995)", () => {
  it("refuses a default model that is not in the catalog, creating nothing", async () => {
    const res = await as.admin.post(TEAM, {
      name: "Skill Registry",
      slug: "skill-registry",
      defaultModelAlias: "no-such-model",
    });
    expect([res.status, res.json.code]).toEqual([422, "unknown_alias"]);
    expect((await as.admin.get(SETTINGS)).json.ready).toBe(false);
  });

  it("enables the Site judge and the default model in the new Registry Workspace", async () => {
    expect((await as.admin.request("PUT", SETTINGS, { judgeAlias: "judge" })).status).toBe(200);
    const res = await as.admin.post(TEAM, {
      name: "Skill Registry",
      slug: "skill-registry",
      defaultModelAlias: "chat",
    });
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    registryTeam = res.json.registryTeam.id as string;
    expect(await models(registryTeam)).toEqual([
      { alias: "chat", is_default: true },
      { alias: "judge", is_default: false },
    ]);
    const audited = await h.admin.query<{ target: { alias: string; enabled: boolean } }>(
      `SELECT target FROM audit_log WHERE action = 'models.team.changed' AND team_id = $1
        ORDER BY seq`,
      [registryTeam],
    );
    expect(audited.rows.map((r) => [r.target.alias, r.target.enabled])).toEqual(
      expect.arrayContaining([
        ["chat", true],
        ["judge", true],
      ]),
    );
  });

  it("enables a new Site judge there too, keeping the Workspace default", async () => {
    expect((await as.admin.request("PUT", SETTINGS, { judgeAlias: "judge-2" })).status).toBe(200);
    expect(await models(registryTeam)).toEqual([
      { alias: "chat", is_default: true },
      { alias: "judge", is_default: false },
      { alias: "judge-2", is_default: false },
    ]);
    // With no model left there, the judge becomes the default as well.
    await h.admin.query(`DELETE FROM team_models WHERE team_id = $1`, [registryTeam]);
    expect((await as.admin.request("PUT", SETTINGS, { judgeAlias: "judge" })).status).toBe(200);
    expect(await models(registryTeam)).toEqual([{ alias: "judge", is_default: true }]);
  });

  it("says why the caller can't re-run, and refuses the re-run the same way", async () => {
    versionId = await submitted();
    const member = await as.admin.get(`/v1/site/skills/registry/${versionId}`);
    expect(member.status, JSON.stringify(member.json)).toBe(200);
    expect(member.json.rerunBlocked).toBeNull();

    const outsider = await as.other.get(`/v1/site/skills/registry/${versionId}`);
    expect(outsider.json.rerunBlocked).toMatchObject({ code: "not_registry_member" });

    await h.admin.query(`DELETE FROM team_models WHERE team_id = $1`, [registryTeam]);
    const noModel = await as.admin.get(`/v1/site/skills/registry/${versionId}`);
    expect(noModel.json.rerunBlocked).toMatchObject({ code: "registry_no_model" });
    expect(noModel.json.rerunBlocked.message).toMatch(/no default model/);
    const blobs = {} as BlobStore;
    const refused = await rerunEvals({ db: h.deps.database.db, blobs }, versionId, ids.admin);
    expect(refused).toMatchObject({ ok: false, status: 409, code: "registry_no_model" });
  });
});
