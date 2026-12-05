import { createHash, randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeEach, describe, expect, inject, it } from "vitest";

/**
 * KOBE-892: `model_logos` holds a site admin's logo override per provider or catalog model: a
 * bundled icon id or an uploaded PNG/SVG. Site-wide (no team_id, no RLS) with full privileges for
 * the app role; the row goes with its provider or catalog model.
 */
const app = new pg.Client({ connectionString: inject("appUrl") });
await app.connect();
afterAll(() => app.end());

const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

let userId = "";
let provider = "";
let alias = "";
beforeEach(async () => {
  userId = randomUUID();
  provider = `p${randomUUID().slice(0, 8)}`;
  alias = `m${randomUUID().slice(0, 8)}`;
  await app.query(`INSERT INTO users (id, name, email) VALUES ($1, 'L', $2)`, [
    userId,
    `${userId}@l.test`,
  ]);
  await app.query(
    `INSERT INTO model_providers (id, kind, name, base_url, created_by)
     VALUES ($1, 'openai_compatible', 'Lab', 'http://lab:8000/v1', $2)`,
    [provider, userId],
  );
  await app.query(
    `INSERT INTO model_catalog (alias, provider_id, model, created_by) VALUES ($1, $2, 'm', $3)`,
    [alias, provider, userId],
  );
});

const upload = (target: { provider?: string; alias?: string }, bytes = png, side = 16) =>
  app.query(
    `INSERT INTO model_logos (provider_id, alias, bytes, content_type, sha256, byte_size, width, height, updated_by)
     VALUES ($1, $2, $3, 'image/png', $4, $5, $6, $6, $7)`,
    [target.provider ?? null, target.alias ?? null, bytes, sha(bytes), bytes.length, side, userId],
  );

const choose = (target: { provider?: string; alias?: string }, bundled: string) =>
  app.query(`INSERT INTO model_logos (provider_id, alias, bundled) VALUES ($1, $2, $3)`, [
    target.provider ?? null,
    target.alias ?? null,
    bundled,
  ]);

const fail = { code: "23514" };

describe("model_logos", () => {
  it("stores one override per provider and per model, and replaces or deletes it", async () => {
    await upload({ provider });
    await choose({ alias }, "claude");
    await expect(choose({ provider }, "openai")).rejects.toMatchObject({ code: "23505" });
    await app.query(`UPDATE model_logos SET bundled = 'qwen' WHERE alias = $1`, [alias]);
    const { rows } = await app.query<{ bundled: string | null }>(
      `SELECT bundled FROM model_logos WHERE alias = $1`,
      [alias],
    );
    expect(rows).toEqual([{ bundled: "qwen" }]);
    await app.query(`DELETE FROM model_logos WHERE provider_id = $1`, [provider]);
    expect(
      (await app.query(`SELECT 1 FROM model_logos WHERE provider_id = $1`, [provider])).rowCount,
    ).toBe(0);
  });

  it("names exactly one target, which must exist", async () => {
    await expect(choose({}, "claude")).rejects.toMatchObject(fail);
    await expect(choose({ provider, alias }, "claude")).rejects.toMatchObject(fail);
    await expect(choose({ provider: "nope-nope" }, "claude")).rejects.toMatchObject({
      code: "23503",
    });
    await expect(choose({ alias: "nope" }, "claude")).rejects.toMatchObject({ code: "23503" });
  });

  it("is either a bundled icon or a whole file, never both or neither", async () => {
    await expect(
      app.query(`INSERT INTO model_logos (alias) VALUES ($1)`, [alias]),
    ).rejects.toMatchObject(fail);
    await expect(
      app.query(
        `INSERT INTO model_logos (alias, bundled, bytes, content_type, sha256, byte_size)
         VALUES ($1, 'claude', $2, 'image/png', $3, $4)`,
        [alias, png, sha(png), png.length],
      ),
    ).rejects.toMatchObject(fail);
    await expect(
      app.query(`INSERT INTO model_logos (alias, bytes) VALUES ($1, $2)`, [alias, png]),
    ).rejects.toMatchObject(fail);
    await expect(choose({ alias }, "../x")).rejects.toMatchObject(fail);
    await expect(choose({ alias }, "Claude")).rejects.toMatchObject(fail);
  });

  it("keeps the upload limits: 256 KiB, 512 px, PNG or SVG, a real digest", async () => {
    const big = Buffer.alloc(256 * 1024 + 1);
    await expect(upload({ alias }, big)).rejects.toMatchObject(fail);
    await expect(upload({ alias }, png, 513)).rejects.toMatchObject(fail);
    await expect(upload({ alias }, png, 0)).rejects.toMatchObject(fail);
    await expect(
      app.query(
        `INSERT INTO model_logos (alias, bytes, content_type, sha256, byte_size)
         VALUES ($1, $2, 'image/jpeg', $3, $4)`,
        [alias, png, sha(png), png.length],
      ),
    ).rejects.toMatchObject({ code: "23514", constraint: "model_logos_content_type" });
    await expect(
      app.query(
        `INSERT INTO model_logos (alias, bytes, content_type, sha256, byte_size)
         VALUES ($1, $2, 'image/png', 'ABC', $3)`,
        [alias, png, png.length],
      ),
    ).rejects.toMatchObject(fail);
    await expect(
      app.query(
        `INSERT INTO model_logos (alias, bytes, content_type, sha256, byte_size)
         VALUES ($1, $2, 'image/png', $3, $4)`,
        [alias, png, sha(png), png.length + 1],
      ),
    ).rejects.toMatchObject(fail);
    await upload({ alias }, Buffer.alloc(256 * 1024), 512);
  });

  it("goes with its catalog model and its provider", async () => {
    await choose({ alias }, "claude");
    await upload({ provider });
    await app.query(`DELETE FROM model_catalog WHERE alias = $1`, [alias]);
    expect((await app.query(`SELECT 1 FROM model_logos WHERE alias = $1`, [alias])).rowCount).toBe(
      0,
    );
    await app.query(`DELETE FROM model_providers WHERE id = $1`, [provider]);
    expect(
      (await app.query(`SELECT 1 FROM model_logos WHERE provider_id = $1`, [provider])).rowCount,
    ).toBe(0);
  });
});
