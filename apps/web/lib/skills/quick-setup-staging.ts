/**
 * Skills QuickSetup staging (KOBE-993): the changes a Site admin has staged but not saved, and
 * the three columns as they would look. Pure: nothing here calls the server; the page sends
 * `toRequest(...)` to /preview and /apply.
 */
import type {
  ApplyResult,
  Change,
  Column,
  Columns,
  ManifestFields,
  PreviewItem,
  Tile,
  TileRef,
  TeamAccess,
} from "./quick-setup-api";

export const DEFAULT_TEAM_ACCESS: TeamAccess = "default_on";

export interface StagedChange {
  readonly id: string;
  readonly op: Change["op"];
  readonly ref: TileRef;
  readonly tile: Tile;
  readonly from: Column;
  /** Absent for a removal. */
  readonly to: Column | null;
  readonly access: TeamAccess;
  /** The admin ticked "I've read these findings" (a Caution scan). */
  readonly acknowledged: boolean;
  /** The admin's edits to the generated manifest (Catalog placements); null = as generated. */
  readonly manifest: ManifestFields | null;
}

export interface StagingState {
  readonly changes: readonly StagedChange[];
  readonly seq: number;
}

export const EMPTY_STAGING: StagingState = { changes: [], seq: 0 };

export type StagingAction =
  | {
      readonly type: "place";
      readonly tile: Tile;
      readonly from: Column;
      readonly to: Column;
      readonly mode: "copy" | "move";
    }
  | {
      readonly type: "relocate";
      readonly id: string;
      readonly to: Column;
      readonly mode: "copy" | "move";
    }
  | { readonly type: "remove"; readonly tile: Tile; readonly from: Column }
  | { readonly type: "drop"; readonly id: string }
  | { readonly type: "setAccess"; readonly id: string; readonly access: TeamAccess }
  | { readonly type: "acknowledge"; readonly id: string; readonly value: boolean }
  | { readonly type: "setManifest"; readonly id: string; readonly manifest: ManifestFields }
  | { readonly type: "settle"; readonly results: readonly ApplyResult[] }
  | { readonly type: "discard" };

export const columnOfRef = (ref: TileRef): Column =>
  ref.kind === "catalog" ? "catalog" : ref.kind === "personal" ? "mine" : "team";

/** Personal skills are kept: nothing is removed from Mine, and moving out of it copies. */
export const canRemoveFrom = (column: Column): boolean => column !== "mine";

const sameRef = (a: TileRef, b: TileRef) => a.kind === b.kind && a.skillId === b.skillId;

function nextId(state: StagingState): { id: string; seq: number } {
  const seq = state.seq + 1;
  return { id: `c${seq}`, seq };
}

function replaceFor(state: StagingState, change: StagedChange): StagingState {
  // One staged change per (skill, destination): a repeat replaces, never doubles up.
  const kept = state.changes.filter(
    (c) =>
      !(sameRef(c.ref, change.ref) && c.to === change.to && c.op !== "remove") ||
      c.id === change.id,
  );
  const withoutRemoval = kept.filter((c) => !(c.op === "remove" && sameRef(c.ref, change.ref)));
  return { ...state, changes: [...withoutRemoval, change] };
}

function place(
  state: StagingState,
  tile: Tile,
  from: Column,
  to: Column,
  requested: "copy" | "move",
  previous?: StagedChange,
): StagingState {
  // Personal skills are kept: a move out of Mine is a copy.
  const mode = from === "mine" ? "copy" : requested;
  if (from === to) return previous ? stagingWithout(state, previous.id) : state;
  if (!previous) {
    const exists = state.changes.some(
      (c) => sameRef(c.ref, tile.ref) && c.to === to && c.op !== "remove",
    );
    if (exists) return state;
  }
  const { id, seq } = nextId(state);
  const change: StagedChange = {
    id: previous?.id ?? id,
    op: mode === "move" ? "move" : "add",
    ref: tile.ref,
    tile,
    from,
    to,
    access: previous?.access ?? DEFAULT_TEAM_ACCESS,
    acknowledged: false,
    manifest: null,
  };
  const base = previous ? stagingWithout(state, previous.id) : { ...state, seq };
  return replaceFor({ ...base, seq: previous ? state.seq : seq }, change);
}

const stagingWithout = (state: StagingState, id: string): StagingState => ({
  ...state,
  changes: state.changes.filter((c) => c.id !== id),
});

const update = (state: StagingState, id: string, patch: Partial<StagedChange>): StagingState => ({
  ...state,
  changes: state.changes.map((c) => (c.id === id ? { ...c, ...patch } : c)),
});

export function stagingReducer(state: StagingState, action: StagingAction): StagingState {
  switch (action.type) {
    case "place":
      return place(state, action.tile, action.from, action.to, action.mode);
    case "relocate": {
      const previous = state.changes.find((c) => c.id === action.id);
      if (!previous || previous.op === "remove") return state;
      if (action.mode === "copy")
        return place(state, previous.tile, previous.from, action.to, "copy");
      return place(
        state,
        previous.tile,
        previous.from,
        action.to,
        previous.op === "move" ? "move" : "copy",
        previous,
      );
    }
    case "remove": {
      if (!canRemoveFrom(action.from)) return state;
      if (state.changes.some((c) => sameRef(c.ref, action.tile.ref) && c.op === "remove"))
        return state;
      const { id, seq } = nextId(state);
      const change: StagedChange = {
        id,
        op: "remove",
        ref: action.tile.ref,
        tile: action.tile,
        from: action.from,
        to: null,
        access: DEFAULT_TEAM_ACCESS,
        acknowledged: false,
        manifest: null,
      };
      // Removing a skill drops whatever move of it was staged.
      const kept = state.changes.filter(
        (c) => !(sameRef(c.ref, action.tile.ref) && c.op === "move"),
      );
      return { changes: [...kept, change], seq };
    }
    case "drop":
      return stagingWithout(state, action.id);
    case "setAccess":
      return update(state, action.id, { access: action.access });
    case "acknowledge":
      return update(state, action.id, { acknowledged: action.value });
    case "setManifest":
      return update(state, action.id, { manifest: action.manifest });
    case "settle":
      return settle(state, action.results);
    case "discard":
      return { ...EMPTY_STAGING, seq: state.seq };
  }
}

/** What a column shows: real tiles (some marked) and pending ones. */
export type ColumnItem =
  | { readonly kind: "tile"; readonly tile: Tile; readonly removal: StagedChange | null }
  | { readonly kind: "pending"; readonly change: StagedChange };

export interface DerivedColumns {
  readonly catalog: readonly ColumnItem[];
  readonly team: readonly ColumnItem[] | null;
  readonly mine: readonly ColumnItem[];
}

function derive(
  column: Column,
  tiles: readonly Tile[],
  staged: readonly StagedChange[],
): ColumnItem[] {
  const items: ColumnItem[] = [];
  for (const tile of tiles) {
    const removal = staged.find((c) => c.op === "remove" && sameRef(c.ref, tile.ref)) ?? null;
    // A staged move takes the tile out of its column, except out of Mine (that copies).
    const moved = staged.some(
      (c) => c.op === "move" && sameRef(c.ref, tile.ref) && c.from === column && column !== "mine",
    );
    if (!moved) items.push({ kind: "tile", tile, removal });
  }
  for (const change of staged) {
    if (change.op !== "remove" && change.to === column) items.push({ kind: "pending", change });
  }
  return items;
}

export function deriveColumns(columns: Columns, staged: readonly StagedChange[]): DerivedColumns {
  return {
    catalog: derive("catalog", columns.catalog, staged),
    team: columns.team ? derive("team", columns.team, staged) : null,
    mine: derive("mine", columns.mine, staged),
  };
}

export const touchesTeam = (staged: readonly StagedChange[]): boolean =>
  staged.some((c) => c.to === "team" || c.from === "team");

/** The body for /preview and /apply; `previews` supplies the digests and generated manifests. */
export function toChanges(
  staged: readonly StagedChange[],
  previews: readonly PreviewItem[] = [],
): Change[] {
  return staged.map((c) => {
    const preview = previews.find((p) => p.id === c.id);
    const base: Change = { id: c.id, op: c.op, ref: c.ref };
    if (c.op === "remove" || c.to === null) return base;
    return {
      ...base,
      to: c.to,
      ...(c.to === "team" ? { access: c.access } : {}),
      ...(c.acknowledged && preview?.findingsDigest
        ? { acknowledged: preview.findingsDigest }
        : {}),
      ...(c.to === "catalog" && (c.manifest ?? preview?.manifest?.fields)
        ? { manifest: c.manifest ?? (preview?.manifest?.fields as ManifestFields) }
        : {}),
    };
  });
}

/** A change that cannot be saved yet: refused, or a Caution not acknowledged. Empty when ready. */
export function blockers(
  staged: readonly StagedChange[],
  previews: readonly PreviewItem[],
): string[] {
  return staged.flatMap((c) => {
    const p = previews.find((x) => x.id === c.id);
    if (!p) return [`${c.tile.name}: not checked yet`];
    if (p.refusal) return [`${p.name}: ${p.refusal.message}`];
    if (p.verdict === "block") return [`${p.name}: the scanner blocks it`];
    if (p.verdict === "caution" && !c.acknowledged) return [`${p.name}: read the findings first`];
    return [];
  });
}

/** One line for the aria-live region. */
export function describeChange(c: StagedChange): string {
  const label = { catalog: "Catalog", team: "Team", mine: "Mine" } as const;
  if (c.op === "remove") return `Staged: remove ${c.tile.name} from ${label[c.from]}.`;
  const to = c.to ? label[c.to] : "";
  return c.op === "move"
    ? `Staged: move ${c.tile.name} from ${label[c.from]} to ${to}.`
    : `Staged: copy ${c.tile.name} to ${to}.`;
}

/**
 * After Apply: what succeeded leaves the staging; what failed stays for another Save. A
 * `partly_done` move (placed, but the source could not be removed) becomes a staged removal of
 * the source, so the retry only removes.
 */
function settle(state: StagingState, results: readonly ApplyResult[]): StagingState {
  const changes = state.changes.flatMap((c): StagedChange[] => {
    const r = results.find((x) => x.id === c.id);
    if (!r || r.code === "setup_mode_off") return [c];
    if (r.ok) return [];
    if (r.code === "partly_done" && c.op === "move") {
      return [{ ...c, op: "remove", to: null, acknowledged: false, manifest: null }];
    }
    return [c];
  });
  return { ...state, changes };
}
