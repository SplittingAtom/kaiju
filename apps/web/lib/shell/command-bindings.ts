/**
 * The live command bindings (KOBE-224): what each registry command does right now, published by
 * the component that owns it (`useBindCommands`) and read by every listing of actions: the `/`
 * menu, and the palette and shortcuts of KOBE-225. One binding per command: when two sources bind
 * the same command, the one mounted later wins (a source keeps its place when it republishes).
 *
 * Split conversations (SC-A, KOBE-916): a source inside a conversation pane binds in that pane's
 * scope. A listing outside every pane (the palette, the shortcuts) sees the unscoped sources and
 * the focused pane's (`setActiveScope`), which win; a listing inside a pane (its `/` menu) sees
 * that pane's (`getFor`), whichever pane is focused.
 */
import type { MenuBinding, MenuBindings, MenuChoice } from "./menu";

export interface CommandBindingsStore {
  /** Replaces what `source` binds, in `scope` (a pane; null: none), keeping its place. */
  set(source: symbol, bindings: MenuBindings, scope?: string | null): void;
  remove(source: symbol): void;
  /** The unscoped sources and the active scope's merged; the same object until something changes. */
  get(): MenuBindings;
  /** The unscoped sources and `scope`'s merged (null: the active scope's), cached alike. */
  getFor(scope: string | null): MenuBindings;
  /** The focused pane's scope; its sources win in `get()`. */
  setActiveScope(scope: string): void;
  subscribe(listener: () => void): () => void;
  /**
   * A listing is open, so bindings whose choices are read lazily (Move's projects) should load
   * them now; a row menu loads them when it opens instead.
   */
  wanted(): boolean;
  setWanted(wanted: boolean): void;
  subscribeWanted(listener: () => void): () => void;
}

function listeners() {
  let set: ReadonlySet<() => void> = new Set();
  return {
    add(listener: () => void) {
      set = new Set([...set, listener]);
      return () => {
        set = new Set([...set].filter((l) => l !== listener));
      };
    },
    emit() {
      for (const l of set) l();
    },
  };
}

/** The scope sources bind in before any pane says it is focused: the first pane. */
export const PRIMARY_SCOPE = "primary";

interface Source {
  readonly bindings: MenuBindings;
  readonly scope: string | null;
}

export function createCommandBindings(): CommandBindingsStore {
  let sources: ReadonlyMap<symbol, Source> = new Map();
  let active = PRIMARY_SCOPE;
  let merged: ReadonlyMap<string, MenuBindings> = new Map();
  let wanted = false;
  const changes = listeners();
  const wants = listeners();
  const getFor = (scope: string | null): MenuBindings => {
    const key = scope ?? active;
    const cached = merged.get(key);
    if (cached !== undefined) return cached;
    const all = [...sources.values()];
    const next = Object.assign(
      {},
      ...all.filter((s) => s.scope === null).map((s) => s.bindings),
      ...all.filter((s) => s.scope === key).map((s) => s.bindings),
    ) as MenuBindings;
    merged = new Map([...merged, [key, next]]);
    return next;
  };
  const update = (next: ReadonlyMap<symbol, Source>) => {
    sources = next;
    merged = new Map();
    changes.emit();
  };
  return {
    set: (source, bindings, scope = null) =>
      update(new Map([...sources, [source, { bindings, scope }]])),
    remove: (source) => {
      if (sources.has(source)) update(new Map([...sources].filter(([k]) => k !== source)));
    },
    get: () => getFor(null),
    getFor,
    setActiveScope: (scope) => {
      if (scope === active) return;
      active = scope;
      changes.emit();
    },
    subscribe: changes.add,
    wanted: () => wanted,
    setWanted: (next) => {
      if (next === wanted) return;
      wanted = next;
      wants.emit();
    },
    subscribeWanted: wants.add,
  };
}

/**
 * What a listing shows of `bindings`: ids, labels, blockers and choices, not the handlers. A
 * publisher republishes only when this changes, so a listing keeps its items (and highlight)
 * while the publisher re-renders, for example on every streamed event.
 */
export function bindingsSignature(bindings: MenuBindings): string {
  return JSON.stringify(
    Object.entries(bindings).map(([id, b]) => [
      id,
      b?.label ?? null,
      b?.blocker ?? null,
      b?.onSelect !== undefined,
      b?.destructive === true,
      b?.choices?.map((c) => [c.key, c.label, c.current === true]) ?? null,
    ]),
  );
}

/**
 * `bindings` with handlers that call whatever `latest()` binds at the time of the call, so a
 * published (and kept) binding always runs the button's current handler.
 */
export function relayBindings(bindings: MenuBindings, latest: () => MenuBindings): MenuBindings {
  const relay = (id: string, b: MenuBinding): MenuBinding => {
    const now = () => (latest() as Readonly<Record<string, MenuBinding | undefined>>)[id];
    const choice = (c: MenuChoice): MenuChoice => ({
      ...c,
      onSelect: () =>
        now()
          ?.choices?.find((x) => x.key === c.key)
          ?.onSelect(),
    });
    return {
      ...b,
      ...(b.onSelect ? { onSelect: () => now()?.onSelect?.() } : {}),
      ...(b.choices ? { choices: b.choices.map(choice) } : {}),
    };
  };
  return Object.fromEntries(
    Object.entries(bindings).flatMap(([id, b]) => (b ? [[id, relay(id, b)]] : [])),
  );
}
