import { describe, expect, it, vi } from "vitest";
import {
  ATTACH_OBJECT_META_KEY,
  AppItemStore,
  appItemsOf,
  attachObjectOf,
  itemsOfReferences,
  kindLabel,
  referencesBody,
  type AppItem,
} from "./app-items";

const link = (over: Record<string, unknown> = {}) => ({
  type: "resource_link",
  uri: "catalyst://lakehouse/cat/ns/orders",
  name: "cat.ns.orders",
  _meta: { "io.kaiju/item-kind": "table" },
  ...over,
});

const FROM = "Lakehouse Picker";

describe("appItemsOf (KOBE-490 ac-1)", () => {
  it("takes valid resource_links with their kind (the app's title is not kept)", () => {
    const { items, dropped } = appItemsOf([
      { type: "text", text: "`cat.ns.orders`" },
      link({ title: "Orders\u202e table" }),
    ]);
    expect(dropped).toBe(0);
    expect(items).toEqual([
      {
        uri: "catalyst://lakehouse/cat/ns/orders",
        name: "cat.ns.orders",
        kind: "table",
      },
    ]);
  });

  it("makes unknown or missing kinds generic", () => {
    const { items } = appItemsOf([
      link({ uri: "a://1", _meta: { "io.kaiju/item-kind": "Weird Kind" } }),
      link({ uri: "a://2", _meta: undefined }),
      link({ uri: "a://3", _meta: { "io.kaiju/item-kind": 7 } }),
      link({ uri: "a://4", _meta: { "io.kobe/item-kind": "spaceship" } }),
      link({ uri: "a://5", _meta: { "io.other/item-kind": "table" } }),
    ]);
    expect(items.map((i) => i.kind)).toEqual(["item", "item", "item", "item", "item"]);
  });

  it("reads the kind under the new key or the old one, the new one first (KOBE-829)", () => {
    const { items } = appItemsOf([
      link({ uri: "a://1", _meta: { "io.kaiju/item-kind": "view" } }),
      link({ uri: "a://2", _meta: { "io.kobe/item-kind": "namespace" } }),
      link({ uri: "a://3", _meta: { "io.kaiju/item-kind": "table", "io.kobe/item-kind": "view" } }),
    ]);
    expect(items.map((i) => i.kind)).toEqual(["view", "namespace", "table"]);
  });

  it("drops invalid blocks: script-like schemes, bad uris, names and titles", () => {
    const bad = [
      link({ uri: "javascript:alert(1)" }),
      link({ uri: "JavaScript:alert(1)" }),
      link({ uri: "data:text/html,x" }),
      link({ uri: "vbscript:x" }),
      link({ uri: "no-scheme" }),
      link({ uri: "a://has space" }),
      link({ uri: `a://${"x".repeat(2048)}` }),
      link({ name: "" }),
      link({ name: "a`b" }),
      link({ name: "a\nb" }),
      link({ name: "x".repeat(201) }),
      link({ name: "orders\uFE0F" }),
      link({ name: "orders\u{E0101}" }),
      link({ name: "or\u200Bders" }),
      link({ title: "t".repeat(513) }),
      link({ uri: 5 }),
    ];
    const { items, dropped } = appItemsOf(bad);
    expect(items).toEqual([]);
    expect(dropped).toBe(bad.length);
  });

  it("de-duplicates by uri and keeps at most 20", () => {
    const many = Array.from({ length: 25 }, (_, i) => link({ uri: `a://${i}`, name: `n${i}` }));
    const { items, dropped } = appItemsOf([link(), link(), ...many]);
    expect(items).toHaveLength(20);
    expect(dropped).toBe(27 - 20);
  });

  it("accepts any app's scheme", () => {
    expect(appItemsOf([link({ uri: "https://example.com/x" })]).items).toHaveLength(1);
    expect(appItemsOf([link({ uri: "notion://page/abc" })]).items).toHaveLength(1);
  });
});

const item = (uri: string, kind: AppItem["kind"] = "table"): AppItem => ({
  uri,
  name: uri,
  kind,
  from: FROM,
});

describe("AppItemStore (KOBE-490)", () => {
  it("adds per draft, de-duplicated by uri, and notifies", () => {
    const store = new AppItemStore();
    const seen = vi.fn();
    store.subscribe(seen);
    store.add("t1", [item("a"), item("b")]);
    store.add("t1", [item("a"), item("c")]);
    store.add("t2", [item("a")]);
    expect(store.forDraft("t1").map((i) => i.uri)).toEqual(["a", "b", "c"]);
    expect(store.forDraft("t2").map((i) => i.uri)).toEqual(["a"]);
    expect(seen).toHaveBeenCalledTimes(3);
  });

  it("keeps snapshots stable and makes new ones on change", () => {
    const store = new AppItemStore();
    const empty = store.snapshot("t");
    expect(store.snapshot("t")).toBe(empty);
    store.add("t", [item("a")]);
    const one = store.snapshot("t");
    expect(one).not.toBe(empty);
    expect(store.snapshot("t")).toBe(one);
  });

  it("removes one, removes what was sent (not what came meanwhile), clears and moves", () => {
    const store = new AppItemStore();
    store.add("t", [item("a"), item("b")]);
    store.remove("t", "a");
    expect(store.forDraft("t").map((i) => i.uri)).toEqual(["b"]);
    const sent = store.forDraft("t");
    store.add("t", [item("c")]);
    store.removeSent("t", sent);
    expect(store.forDraft("t").map((i) => i.uri)).toEqual(["c"]);
    store.move("t", "u");
    expect(store.forDraft("t")).toEqual([]);
    expect(store.forDraft("u").map((i) => i.uri)).toEqual(["c"]);
    store.clear("u");
    expect(store.forDraft("u")).toEqual([]);
  });

  it("refuses more than 20 chips in a draft", () => {
    const store = new AppItemStore();
    store.add(
      "t",
      Array.from({ length: 20 }, (_, i) => item(`u${i}`)),
    );
    expect(store.add("t", [item("x")])).toBe(false);
    expect(store.forDraft("t")).toHaveLength(20);
  });

  it("shows a note when an app sent nothing usable; the next change clears it", () => {
    const store = new AppItemStore();
    store.refused("t", FROM);
    expect(store.snapshot("t").note).toBe("Lakehouse Picker sent items Kaiju could not use.");
    store.add("t", [item("a")]);
    expect(store.snapshot("t").note).toBeUndefined();
  });
});

describe("itemsOfReferences (review LOW-4)", () => {
  it("makes a sent message's references chips again, unique by kind and name", () => {
    const store = new AppItemStore();
    const refs = [
      { name: "c.n.t", kind: "table" as const },
      { name: "c.n.t", kind: "view" as const },
    ];
    store.add("edit:m", itemsOfReferences(refs));
    store.add("edit:m", itemsOfReferences(refs));
    expect(referencesBody(store.forDraft("edit:m"))).toEqual(refs);
  });
});

describe("referencesBody and kindLabel", () => {
  it("sends names and kinds only, unique", () => {
    expect(referencesBody([item("a"), { ...item("a2"), name: "a" }, item("b", "view")])).toEqual([
      { name: "a", kind: "table" },
      { name: "b", kind: "view" },
    ]);
  });

  it("labels kinds", () => {
    expect(kindLabel("table")).toBe("Table");
    expect(kindLabel("item")).toBe("Item");
  });
});

describe("composer.attachObject: a picker's describe and sample calls (KOBE-1002)", () => {
  const ATTACH = {
    objectKind: "table",
    ref: "cat.ns.orders",
    describe: { tool: "describe_table", arguments: { table: "cat.ns.orders" } },
    sample: { tool: "sample_rows", arguments: { table: "cat.ns.orders", limit: 20 } },
  };

  it("keeps a valid hook value on the item", () => {
    const { items } = appItemsOf([
      link({ _meta: { "io.kaiju/item-kind": "table", [ATTACH_OBJECT_META_KEY]: ATTACH } }),
    ]);
    expect(items).toEqual([
      {
        uri: "catalyst://lakehouse/cat/ns/orders",
        name: "cat.ns.orders",
        kind: "table",
        attach: ATTACH,
      },
    ]);
  });

  it("ignores a malformed value but keeps the chip", () => {
    for (const bad of [
      { ...ATTACH, describe: { tool: "rm -rf", arguments: {} } },
      { ...ATTACH, objectKind: "database" },
      { ...ATTACH, ref: "a\u0000b" },
      { ...ATTACH, extra: true },
      "describe_table",
    ]) {
      const { items } = appItemsOf([link({ _meta: { [ATTACH_OBJECT_META_KEY]: bad } })]);
      expect(items).toHaveLength(1);
      expect(items[0]?.attach).toBeUndefined();
    }
  });

  it("reads own properties only", () => {
    const meta = Object.create({ [ATTACH_OBJECT_META_KEY]: ATTACH }) as Record<string, unknown>;
    expect(attachObjectOf(meta)).toBeUndefined();
    expect(attachObjectOf(undefined)).toBeUndefined();
  });
});

describe("AppItemStore: a picker's item upgrades a dragged one (KOBE-1002 review)", () => {
  const dragged: AppItem = { uri: "catalyst://x/t", name: "cat.ns.t", kind: "table", from: FROM };
  const C = "11111111-1111-4111-8111-111111111111";

  it("the same uri again with its connector gets the connector and the hook, in place", () => {
    const store = new AppItemStore();
    const other: AppItem = { ...dragged, uri: "catalyst://x/u", name: "cat.ns.u" };
    store.add("d", [dragged, other]);
    const attach = { ref: "cat.ns.t" };
    expect(store.add("d", [{ ...dragged, connectorId: C, attach }])).toBe(true);
    const items = store.forDraft("d");
    expect(items.map((i) => i.uri)).toEqual(["catalyst://x/t", "catalyst://x/u"]);
    expect(items[0]).toEqual({ ...dragged, connectorId: C, attach });
  });

  it("an item that already has a connector is left as it is", () => {
    const store = new AppItemStore();
    store.add("d", [{ ...dragged, connectorId: C }]);
    const before = store.snapshot("d");
    store.add("d", [{ ...dragged, connectorId: "22222222-2222-4222-8222-222222222222" }]);
    expect(store.forDraft("d")[0]?.connectorId).toBe(C);
    expect(store.snapshot("d")).toBe(before);
  });
});
