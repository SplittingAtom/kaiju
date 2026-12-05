import { createHash } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { runWithAuditContext } from "../audit/context.js";
import { teamModelsResponseSchema } from "../openapi/models.js";
import { createTeamWithAdmin } from "../teams/members.js";
import { RawBody, type TestBrowser } from "../testing/browser.js";
import { REVIEW_REFUSED_SVGS, png, svg } from "../testing/branding-fixtures.js";
import { openHarness, type Harness } from "../testing/harness.js";

/**
 * KOBE-892: model and provider logos. Automatic bundled icons in the site and team model lists;
 * site admins choose another bundled icon, upload a PNG/SVG, or reset; every change audited; any
 * signed-in user fetches an uploaded logo with the site logo's safe headers.
 */
let h: Harness;
let as: { owner: TestBrowser; admin: TestBrowser; alice: TestBrowser; anon: TestBrowser };
const ids = { owner: "", admin: "", alice: "" };
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const LOGOS = "/v1/site/models/logos";

function multipart(data: Uint8Array, count = 1) {
  const boundary = "----kaijulogo";
  const parts: Buffer[] = [];
  for (let i = 0; i < count; i += 1) {
    parts.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="logo.png"\r\n` +
          `Content-Type: image/png\r\n\r\n`,
      ),
      Buffer.from(data),
      Buffer.from("\r\n"),
    );
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  const bytes = Buffer.concat(parts);
  return {
    raw: new RawBody(bytes, `multipart/form-data; boundary=${boundary}`),
    headers: { "content-length": String(bytes.length) },
  };
}

const upload = (b: TestBrowser, path: string, data: Uint8Array, count = 1) => {
  const m = multipart(data, count);
  return b.request("PUT", `${LOGOS}/${path}/file`, m.raw, m.headers);
};

let since = 0;
async function logoEvents() {
  const { rows } = await h.admin.query<{ target: Record<string, unknown> }>(
    `SELECT target FROM audit_log WHERE action = 'models.logo.changed' AND seq > $1 ORDER BY seq`,
    [since],
  );
  return rows.map((r) => r.target);
}

type Listed = { alias?: string; id?: string; logo: Record<string, unknown> };
const siteList = async () => {
  const res = await as.admin.get("/v1/site/models");
  expect(res.status).toBe(200);
  return res.json as { providers: Listed[]; catalog: Listed[] };
};
const teamLogo = async (alias: string) => {
  const res = await as.alice.get("/v1/team/models");
  expect(teamModelsResponseSchema.safeParse(res.json).error).toBeUndefined();
  return (res.json as { models: Listed[] }).models.find((m) => m.alias === alias)?.logo;
};

beforeAll(async () => {
  h = await openHarness();
  ids.owner = await h.createUser("owner@logos.test", "owner");
  ids.admin = await h.createUser("admin@logos.test", "admin");
  ids.alice = await h.createUser("alice@logos.test");
  const db = h.deps.database.db;
  const team = await runWithAuditContext(
    { actor: { kind: "user", id: ids.alice }, ip: null, userAgent: null },
    () => createTeamWithAdmin(db, { slug: "logos", name: "Logos" }, ids.alice),
  );
  as = {
    owner: await h.signIn("owner@logos.test"),
    admin: await h.signIn("admin@logos.test"),
    alice: await h.signIn("alice@logos.test"),
    anon: h.browser(),
  };
  expect((await as.alice.put("/v1/me/teams/active", { teamId: team.id })).status).toBe(200);
  as.alice.team = team.id;
  // The test install's shape: Anthropic, Ollama Cloud and a LAN Ollama behind an OpenAI-compatible
  // endpoint, plus a lab server Kaiju knows nothing about.
  await h.admin.query(
    `INSERT INTO model_providers (id, kind, name, base_url, api_key_enc, created_by) VALUES
       ('anthropic', 'anthropic', 'Anthropic', NULL, 'sealed', $1),
       ('ollama', 'openai_compatible', 'Ollama Cloud', 'https://ollama.com/v1', NULL, $1),
       ('mac-mini', 'openai_compatible', 'Mac mini', 'http://10.0.0.9:11434/v1', NULL, $1),
       ('lab', 'openai_compatible', 'Lab', 'http://lab:8000/v1', NULL, $1)`,
    [ids.owner],
  );
  await h.admin.query(
    `INSERT INTO model_catalog (alias, provider_id, model, created_by) VALUES
       ('sonnet', 'anthropic', 'claude-sonnet-4-5', $1),
       ('kimi', 'ollama', 'kimi-k2.7-code', $1),
       ('glm', 'ollama', 'glm-5.3', $1),
       ('qwen', 'mac-mini', 'qwen3.5:9b', $1),
       ('embed', 'mac-mini', 'nomic-embed-text', $1),
       ('house', 'lab', 'house-model-1', $1)`,
    [ids.owner],
  );
}, 120_000);

afterAll(() => h?.close());

beforeEach(async () => {
  await h.admin.query(`DELETE FROM model_logos`);
  const { rows } = await h.admin.query<{ seq: string | null }>(
    `SELECT max(seq) AS seq FROM audit_log`,
  );
  since = Number(rows[0]?.seq ?? 0);
});

describe("automatic logos (ac-1)", () => {
  it("matches each model's family, then its provider, then the default", async () => {
    const { providers, catalog } = await siteList();
    const byId = Object.fromEntries(providers.map((p) => [p.id, p.logo]));
    expect(byId).toEqual({
      anthropic: { source: "matched", icon: "anthropic" },
      ollama: { source: "matched", icon: "ollama" },
      "mac-mini": { source: "matched", icon: "ollama" },
      lab: { source: "default" },
    });
    const byAlias = Object.fromEntries(catalog.map((m) => [m.alias, m.logo]));
    expect(byAlias).toEqual({
      sonnet: { source: "matched", icon: "claude" },
      kimi: { source: "matched", icon: "kimi" },
      glm: { source: "matched", icon: "zhipu" },
      qwen: { source: "matched", icon: "qwen" },
      embed: { source: "provider", icon: "ollama" },
      house: { source: "default" },
    });
    expect(await teamLogo("kimi")).toEqual({ source: "matched", icon: "kimi" });
  });
});

describe("overrides (ac-2)", () => {
  it("a site admin chooses a bundled icon; members see it; it is audited and persists", async () => {
    const res = await as.admin.put(`${LOGOS}/model/house`, { icon: "huggingface" });
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    expect(res.json).toEqual({ logo: { source: "chosen", icon: "huggingface" } });
    expect(await teamLogo("house")).toEqual({ source: "chosen", icon: "huggingface" });
    // The same icon again changes nothing and records nothing more.
    await as.admin.put(`${LOGOS}/model/house`, { icon: "huggingface" });
    expect(await logoEvents()).toEqual([
      { target: "model", alias: "house", change: "bundled", icon: "huggingface" },
    ]);
  });

  it("a provider's override reaches its models that match no family", async () => {
    await as.admin.put(`${LOGOS}/provider/lab`, { icon: "nvidia" });
    const { catalog } = await siteList();
    expect(catalog.find((m) => m.alias === "house")?.logo).toEqual({
      source: "provider",
      icon: "nvidia",
    });
    expect(await logoEvents()).toEqual([
      { target: "provider", providerId: "lab", change: "bundled", icon: "nvidia" },
    ]);
  });

  it("uploads a PNG, serves it to members with safe headers, and resets to automatic", async () => {
    const file = png(64, 64);
    const res = await upload(as.owner, "model/sonnet", file);
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    const url = `/v1/model-logos/model/sonnet?v=${sha(file)}`;
    expect(res.json).toEqual({ logo: { source: "uploaded", url } });
    expect(await teamLogo("sonnet")).toEqual({ source: "uploaded", url });

    const served = await as.alice.get(url);
    expect(served.status).toBe(200);
    expect(Buffer.from(served.bytes).equals(Buffer.from(file))).toBe(true);
    expect(served.headers.get("content-type")).toBe("image/png");
    expect(served.headers.get("x-content-type-options")).toBe("nosniff");
    expect(served.headers.get("content-security-policy")).toBe(
      "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    );
    expect(served.headers.get("cache-control")).toBe("private, max-age=31536000, immutable");
    const stale = await as.alice.get("/v1/model-logos/model/sonnet");
    expect(stale.headers.get("cache-control")).toBe("no-cache");
    const etag = served.headers.get("etag") ?? "";
    expect((await as.alice.get(url, { "if-none-match": etag })).status).toBe(304);
    expect((await as.anon.get(url)).status).toBe(401);

    const reset = await as.admin.delete(`${LOGOS}/model/sonnet`);
    expect(reset.json).toEqual({ logo: { source: "matched", icon: "claude" } });
    expect((await as.alice.get(url)).status).toBe(404);
    // A second reset has nothing to remove: no event.
    expect((await as.admin.delete(`${LOGOS}/model/sonnet`)).status).toBe(200);
    expect(await logoEvents()).toEqual([
      { target: "model", alias: "sonnet", change: "uploaded", sha256: sha(file) },
      { target: "model", alias: "sonnet", change: "reset" },
    ]);
  });

  it("is for site admins only", async () => {
    expect((await as.alice.put(`${LOGOS}/model/house`, { icon: "openai" })).status).toBe(403);
    expect((await upload(as.alice, "model/house", png())).status).toBe(403);
    expect((await as.alice.delete(`${LOGOS}/model/house`)).status).toBe(403);
    expect((await as.anon.put(`${LOGOS}/model/house`, { icon: "openai" })).status).toBe(401);
    expect(await logoEvents()).toEqual([]);
  });

  it("refuses unknown targets and icons", async () => {
    expect((await as.admin.put(`${LOGOS}/model/nope`, { icon: "openai" })).status).toBe(404);
    expect((await as.admin.put(`${LOGOS}/team/house`, { icon: "openai" })).status).toBe(404);
    expect((await as.admin.put(`${LOGOS}/provider/NOPE`, { icon: "openai" })).status).toBe(404);
    expect((await as.admin.put(`${LOGOS}/model/house`, { icon: "../x" })).status).toBe(400);
    expect((await as.admin.put(`${LOGOS}/model/house`, { icon: "openai", x: 1 })).status).toBe(
      400,
    );
    expect((await upload(as.admin, "model/nope", png())).status).toBe(404);
    expect(await logoEvents()).toEqual([]);
  });
});

describe("uploads are checked and served safely (ac-3)", () => {
  it.each(REVIEW_REFUSED_SVGS.slice(0, 6))("refuses a malicious SVG: $name", async ({ bytes }) => {
    const res = await upload(as.admin, "model/house", bytes);
    expect(res.status).toBe(422);
    expect(res.json).toMatchObject({ code: "svg_refused" });
    expect(await logoEvents()).toEqual([]);
  });

  it("refuses a script and an event handler, and stores a clean SVG as uploaded", async () => {
    for (const inner of ["<script>alert(1)</script>", '<rect onload="alert(1)"/>']) {
      expect((await upload(as.admin, "model/house", svg(inner))).json).toMatchObject({
        code: "svg_refused",
      });
    }
    const clean = svg();
    expect((await upload(as.admin, "model/house", clean)).status).toBe(200);
    const served = await as.alice.get(`/v1/model-logos/model/house?v=${sha(clean)}`);
    expect(served.headers.get("content-type")).toBe("image/svg+xml");
    expect(served.headers.get("content-security-policy")).toContain("sandbox");
  });

  it("refuses big, oversized, wrong-type and multi-file uploads", async () => {
    expect((await upload(as.admin, "model/house", png(513, 10))).json).toMatchObject({
      code: "image_too_large",
    });
    expect((await upload(as.admin, "model/house", Buffer.from("GIF89a...."))).status).toBe(415);
    const big = Buffer.concat([Buffer.from(png()), Buffer.alloc(256 * 1024)]);
    expect((await upload(as.admin, "model/house", big)).status).toBe(413);
    expect((await upload(as.admin, "model/house", png(), 2)).status).toBe(400);
    const json = await as.admin.put(`${LOGOS}/model/house/file`, { icon: "openai" });
    expect(json.status).toBe(415);
    expect(await logoEvents()).toEqual([]);
  });

  it("goes with its catalog model", async () => {
    await as.admin.put(`${LOGOS}/model/embed`, { icon: "jina" });
    await h.admin.query(`DELETE FROM model_catalog WHERE alias = 'embed'`);
    expect((await h.admin.query(`SELECT 1 FROM model_logos`)).rowCount).toBe(0);
    await h.admin.query(
      `INSERT INTO model_catalog (alias, provider_id, model, created_by)
       VALUES ('embed', 'mac-mini', 'nomic-embed-text', $1)`,
      [ids.owner],
    );
  });
});
