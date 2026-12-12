import {
  CONTEXT_STARTER_OBJECT_KINDS,
  CONTEXT_STARTER_OBJECT_REF_MAX,
  contextStarterToolCallSchema,
  ITEM_REFERENCES_MAX,
  itemKindOfMeta,
  itemReferenceNameSchema,
  type ItemKind,
  type ItemReference,
} from "@kaiju/protocol";
import { z } from "zod";

/**
 * Items an MCP App puts in the composer (KOBE-490): MCP `resource_link` blocks in a `ui/message`,
 * each a removable chip in the chip row of that thread's composer, de-duplicated by uri. Generic:
 * any app, any uri scheme but script-like ones. Chips never send anything by themselves; the
 * member's next message names the ones still shown (`references`).
 */
export const ITEM_URI_MAX = 2048;
export const ITEM_TITLE_MAX = 512;
/** Schemes a link may never use (they run or embed content). */
const REFUSED_SCHEMES = new Set(["javascript", "data", "vbscript"]);

/**
 * One resource_link as Kaiju keeps it: its kind is generic outside the vocabulary. The app's
 * `title` is not kept: the chip shows (and its hover spells out) exactly the name that is sent.
 */
export interface LinkedItem {
  readonly uri: string;
  readonly name: string;
  readonly kind: ItemKind;
  /** What the picker declared for context-aware starters (`composer.attachObject`), if anything. */
  readonly attach?: AttachObject | undefined;
}

/** One chip: the item and the app's title, for "from …". */
export interface AppItem extends LinkedItem {
  readonly from: string;
  /**
   * The connector of the app that added it (KOBE-1002): known for an app's own `ui/message`, not
   * for a sent message's references or a drag. Only then is it a context-starter artifact.
   */
  readonly connectorId?: string | undefined;
}

/**
 * The `composer.attachObject` hook (KOBE-1002, spec smart-starters §7.3 "Sampling and access"):
 * a picker's resource_link may carry, under this `_meta` key, the object's kind and reference and
 * the read-only calls that describe and sample it. Kaiju passes them to
 * `POST /v1/context-starters`, whose server checks each tool again (pinned, read-only, exposed,
 * allowed by policy) before it runs one. A malformed value is ignored (the chip still goes in).
 */
export const ATTACH_OBJECT_META_KEY = "io.kaiju/attach-object";

const attachObjectSchema = z.strictObject({
  objectKind: z.enum(CONTEXT_STARTER_OBJECT_KINDS).optional(),
  ref: z
    .string()
    .min(1)
    .max(CONTEXT_STARTER_OBJECT_REF_MAX)
    .regex(/^[^\p{Cc}\p{Cf}]+$/u)
    .optional(),
  describe: contextStarterToolCallSchema.optional(),
  sample: contextStarterToolCallSchema.optional(),
});
export type AttachObject = z.infer<typeof attachObjectSchema>;

/** The hook's value of a resource_link's `_meta`, own properties only; undefined when absent or invalid. */
export function attachObjectOf(
  meta: Readonly<Record<string, unknown>> | undefined,
): AttachObject | undefined {
  if (meta === undefined || !Object.hasOwn(meta, ATTACH_OBJECT_META_KEY)) return undefined;
  const parsed = attachObjectSchema.safeParse(meta[ATTACH_OBJECT_META_KEY]);
  return parsed.success ? parsed.data : undefined;
}

/** No space, control or format characters; a scheme first. */
const URI_PATTERN = /^([a-z][a-z0-9+.-]*):[^\s\p{Cc}\p{Cf}]+$/iu;

const uriSchema = z
  .string()
  .max(ITEM_URI_MAX)
  .refine((uri) => {
    const scheme = URI_PATTERN.exec(uri)?.[1]?.toLowerCase();
    return scheme !== undefined && !REFUSED_SCHEMES.has(scheme);
  }, "uri");

/** A resource_link block (MCP 2025-06-18), every field Kaiju reads bounded. */
export const resourceLinkSchema = z.looseObject({
  type: z.literal("resource_link"),
  uri: uriSchema,
  name: itemReferenceNameSchema,
  title: z.string().max(ITEM_TITLE_MAX).optional(),
  mimeType: z.string().max(256).optional(),
  _meta: z.record(z.string(), z.unknown()).optional(),
});

/**
 * The usable resource_links of a `ui/message`'s content (first {@link ITEM_REFERENCES_MAX},
 * unique by uri) and how many link blocks were dropped as invalid or extra.
 */
export function appItemsOf(content: readonly Record<string, unknown>[]): {
  readonly items: readonly LinkedItem[];
  readonly dropped: number;
} {
  const links = content.filter((b) => b["type"] === "resource_link");
  const items: LinkedItem[] = [];
  for (const block of links) {
    const parsed = resourceLinkSchema.safeParse(block);
    if (!parsed.success || items.length >= ITEM_REFERENCES_MAX) continue;
    if (items.some((i) => i.uri === parsed.data.uri)) continue;
    const attach = attachObjectOf(parsed.data._meta);
    items.push({
      uri: parsed.data.uri,
      name: parsed.data.name,
      kind: itemKindOfMeta(parsed.data._meta),
      ...(attach === undefined ? {} : { attach }),
    });
  }
  return { items, dropped: links.length - items.length };
}

/**
 * A sent message's references as chips again (edit, KOBE-490 review LOW-4): no uri was kept, so
 * a stand-in keyed by kind and name de-duplicates them; no app named.
 */
export function itemsOfReferences(refs: readonly ItemReference[]): AppItem[] {
  return refs.map((r) => ({
    uri: `kaiju-reference:${r.kind}:${encodeURIComponent(r.name)}`,
    name: r.name,
    kind: r.kind,
    from: "",
  }));
}

/** "Table", "View", … for the accessible name; unknown kinds read "Item". */
export function kindLabel(kind: string): string {
  return kind.charAt(0).toUpperCase() + kind.slice(1).replace(/-/g, " ");
}

/** The chips' `references` for the message body: names and kinds, unique. */
export function referencesBody(items: readonly AppItem[]): ItemReference[] {
  const seen = new Set<string>();
  return items
    .map((i) => ({ name: i.name, kind: i.kind }))
    .filter((r) => {
      const key = `${r.kind}\u0000${r.name}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, ITEM_REFERENCES_MAX);
}

type Listener = () => void;
interface DraftItems {
  readonly items: readonly AppItem[];
  /** Shown when an app sent links and none was usable; cleared by the next change. */
  readonly note?: string | undefined;
}
const NONE: DraftItems = { items: [] };

/** Chips per composer draft (the thread id or NEW_DRAFT), observable. Every change makes new objects. */
export class AppItemStore {
  #byDraft: ReadonlyMap<string, DraftItems> = new Map();
  #listeners: readonly Listener[] = [];

  subscribe = (listener: Listener): (() => void) => {
    this.#listeners = [...this.#listeners, listener];
    return () => {
      this.#listeners = this.#listeners.filter((l) => l !== listener);
    };
  };

  #put(draft: string, next: DraftItems) {
    const map = new Map(this.#byDraft);
    if (next.items.length === 0 && next.note === undefined) map.delete(draft);
    else map.set(draft, next);
    this.#byDraft = map;
    for (const l of this.#listeners) l();
  }

  /**
   * Adds the items not shown yet (by uri), at most {@link ITEM_REFERENCES_MAX} in all. An item
   * shown without a connector (dragged out of a frame) that comes again from its app with one
   * takes the connector and the app's hook in place (KOBE-1002), so it suggests starters too.
   */
  add(draft: string, items: readonly AppItem[]): boolean {
    let upgraded = false;
    const current = this.snapshot(draft).items.map((shown) => {
      if (shown.connectorId !== undefined) return shown;
      const again = items.find((i) => i.uri === shown.uri && i.connectorId !== undefined);
      if (again === undefined) return shown;
      upgraded = true;
      return {
        ...shown,
        connectorId: again.connectorId,
        ...(again.attach === undefined ? {} : { attach: again.attach }),
      };
    });
    const fresh = items.filter(
      (item, i) =>
        !current.some((c) => c.uri === item.uri) &&
        items.findIndex((o) => o.uri === item.uri) === i,
    );
    const room = ITEM_REFERENCES_MAX - current.length;
    if (room <= 0 && fresh.length > 0) {
      if (upgraded) this.#put(draft, { items: current });
      return false;
    }
    if (fresh.length === 0 && !upgraded && this.snapshot(draft).note === undefined) return true;
    this.#put(draft, { items: [...current, ...fresh.slice(0, Math.max(room, 0))] });
    return true;
  }

  /** The app sent links and none was usable: a note in the chip row, nothing else. */
  refused(draft: string, from: string): void {
    this.#put(draft, {
      items: this.snapshot(draft).items,
      note: `${from} sent items Kaiju could not use.`,
    });
  }

  remove(draft: string, uri: string): void {
    const current = this.snapshot(draft);
    if (!current.items.some((i) => i.uri === uri)) return;
    this.#put(draft, { items: current.items.filter((i) => i.uri !== uri) });
  }

  /** After a send: drops the chips that went; one an app added meanwhile stays. */
  removeSent(draft: string, sent: readonly AppItem[]): void {
    const current = this.snapshot(draft).items;
    const left = current.filter((i) => !sent.includes(i));
    if (left.length === current.length && this.snapshot(draft).note === undefined) return;
    this.#put(draft, { items: left });
  }

  clear(draft: string): void {
    if (this.#byDraft.has(draft)) this.#put(draft, NONE);
  }

  /** A new conversation's chips follow it when its first message did not go (KOBE-194). */
  move(from: string, to: string): void {
    const items = this.snapshot(from).items;
    if (items.length === 0) return;
    this.clear(from);
    this.add(to, items);
  }

  /** A stable snapshot (the same object until the draft's chips change). */
  snapshot(draft: string): DraftItems {
    return this.#byDraft.get(draft) ?? NONE;
  }

  forDraft(draft: string): readonly AppItem[] {
    return this.snapshot(draft).items;
  }
}
