import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  auditLog,
  eq,
  gatewayProviderName,
  modelCatalog,
  modelProviders,
  siteSettings,
  sql,
  type KaijuDb,
} from "@kaiju/db";
import { openHarness, type Harness } from "../testing/harness.js";

/** The LAN provider's gateway name (an older prefix the rename kept on purpose). */
const LAN = gatewayProviderName("lan", "openai_compatible");
import type { ListedModel } from "./bifrost-admin.js";
import { IMAGE_BACKFILL_SETTING, backfillImageInput } from "./image-backfill.js";

/**
 * KOBE-1144 backfill (Chris 2026-12-27): once per install, tick "Accepts images (vision)." for the
 * catalog models Bifrost reports as image-capable; never re-tick a box an admin cleared.
 */
let h: Harness;
let db: KaijuDb;
let admin: string;
const silent = { info: () => undefined, warn: () => undefined } as never;

beforeAll(async () => {
  h = await openHarness({});
  db = h.deps.database.db;
  admin = await h.createUser("image-backfill@models.test");
});
afterAll(() => h.close());

async function reset() {
  await db.delete(modelCatalog);
  await db.delete(modelProviders);
  await db.delete(siteSettings).where(eq(siteSettings.key, IMAGE_BACKFILL_SETTING));
  await db.insert(modelProviders).values([
    { id: "openai", kind: "openai", name: "OpenAI", apiKeyEnc: "v2.test.sealed", createdBy: admin },
    { id: "lan", kind: "openai_compatible", name: "LAN", baseUrl: "http://x", createdBy: admin },
  ]);
}

const entry = (alias: string, providerId: string, model: string, image = false) => ({
  alias,
  providerId,
  model,
  inputModalities: image ? ["text", "image"] : ["text"],
  createdBy: admin,
});

const modalities = async () =>
  Object.fromEntries(
    (await db.select().from(modelCatalog)).map((r) => [r.alias, r.inputModalities.join(",")]),
  );

/** A stand-in for Bifrost's model list per gateway provider; `down` providers fail. */
function bifrost(lists: Record<string, ListedModel[]>, down = new Set<string>()) {
  const asked: string[] = [];
  return {
    asked,
    listModelInfo: async (provider: string) => {
      asked.push(provider);
      if (down.has(provider)) throw new Error("unavailable");
      return lists[provider] ?? [];
    },
  };
}

describe("image input backfill (KOBE-1144)", () => {
  it("ticks text-only models Bifrost reports as image-capable, once", async () => {
    await reset();
    await db
      .insert(modelCatalog)
      .values([
        entry("eye", "openai", "gpt-eye"),
        entry("plain", "openai", "gpt-text"),
        entry("unknown", "openai", "gpt-unlisted"),
        entry("already", "openai", "gpt-both", true),
      ]);
    const gw = bifrost({
      openai: [
        { name: "openai/gpt-eye", inputModalities: ["text", "image"] },
        { name: "gpt-text", inputModalities: ["text"] },
        { name: "gpt-both", inputModalities: ["text", "image"] },
      ],
    });
    expect(await backfillImageInput(db, gw, silent)).toMatchObject({ ticked: ["eye"], done: true });
    expect(await modalities()).toEqual({
      eye: "text,image",
      plain: "text",
      unknown: "text",
      already: "text,image",
    });
    const audits = await db
      .select({ target: auditLog.target, actorKind: auditLog.actorKind })
      .from(auditLog)
      .where(
        sql`${auditLog.action} = 'models.catalog.changed' AND ${auditLog.target}->>'alias' = 'eye'`,
      );
    expect(audits).toEqual([
      {
        actorKind: "system",
        target: expect.objectContaining({ change: "updated", imageSupportChanged: true }),
      },
    ]);

    // An admin clears it; later passes never tick it again (nor a model added afterwards).
    await db
      .update(modelCatalog)
      .set({ inputModalities: ["text"] })
      .where(eq(modelCatalog.alias, "eye"));
    await db.insert(modelCatalog).values(entry("later", "openai", "gpt-both"));
    expect(await backfillImageInput(db, gw, silent)).toMatchObject({ ticked: [], done: true });
    expect(await modalities()).toMatchObject({ eye: "text", later: "text" });
    expect(gw.asked).toEqual(["openai"]);
  });

  it("skips a model whose image setting an admin already changed", async () => {
    await reset();
    await db.insert(modelCatalog).values(entry("cleared", "openai", "gpt-eye"));
    await db.execute(sql`
      INSERT INTO audit_log (actor_kind, actor_id, action, target)
      VALUES ('user', ${admin}, 'models.catalog.changed',
              ${JSON.stringify({ alias: "cleared", change: "updated", imageSupportChanged: true })}::jsonb)`);
    const gw = bifrost({ openai: [{ name: "gpt-eye", inputModalities: ["text", "image"] }] });
    expect(await backfillImageInput(db, gw, silent)).toMatchObject({ ticked: [], done: true });
    expect(await modalities()).toEqual({ cleared: "text" });
  });

  it("retries a provider Bifrost could not answer for, and only the models it had at first", async () => {
    await reset();
    await db
      .insert(modelCatalog)
      .values([entry("a", "openai", "gpt-eye"), entry("b", "lan", "llava")]);
    const lists = {
      openai: [{ name: "gpt-eye", inputModalities: ["text", "image"] }],
      [LAN]: [{ name: "llava", inputModalities: ["text", "image"] }],
    };
    const first = bifrost(lists, new Set([LAN]));
    expect(await backfillImageInput(db, first, silent)).toMatchObject({
      ticked: ["a"],
      done: false,
    });
    await db.insert(modelCatalog).values(entry("c", "lan", "llava-2"));
    const second = bifrost({
      ...lists,
      [LAN]: [...(lists[LAN] ?? []), { name: "llava-2", inputModalities: ["text", "image"] }],
    });
    expect(await backfillImageInput(db, second, silent)).toMatchObject({
      ticked: ["b"],
      done: true,
    });
    expect(second.asked).toEqual([LAN]);
    expect(await modalities()).toEqual({ a: "text,image", b: "text,image", c: "text" });
  });
});
