import { describe, expect, it } from "vitest";
import type { Columns, PreviewItem, Tile } from "./quick-setup-api";
import {
  EMPTY_STAGING,
  blockers,
  deriveColumns,
  stagingReducer,
  toChanges,
  type StagingAction,
  type StagingState,
} from "./quick-setup-staging";

const tile = (kind: Tile["ref"]["kind"], id: string, name = id): Tile => ({
  ref: { kind, skillId: id },
  name,
  description: "",
  semver: "1.0.0",
  verdict: "pass",
  access: null,
  pinMode: null,
  hasManifest: true,
  state: null,
});
const A = tile("catalog", "a", "alpha");
const M = tile("personal", "m", "mine-skill");
const T = tile("team_skill", "t", "team-skill");
const COLUMNS: Columns = { catalog: [A], team: [T], mine: [M] };
const run = (...actions: StagingAction[]): StagingState =>
  actions.reduce(stagingReducer, EMPTY_STAGING);

describe("staging reducer", () => {
  it("copies: the source stays and a pending tile appears with On by default", () => {
    const s = run({ type: "place", tile: A, from: "catalog", to: "team", mode: "copy" });
    expect(s.changes).toMatchObject([{ op: "add", to: "team", access: "default_on" }]);
    const d = deriveColumns(COLUMNS, s.changes);
    expect(d.catalog.map((i) => i.kind)).toEqual(["tile"]);
    expect(d.team?.map((i) => i.kind)).toEqual(["tile", "pending"]);
  });

  it("moves: the source leaves its column, except out of Mine", () => {
    const s = run(
      { type: "place", tile: T, from: "team", to: "catalog", mode: "move" },
      { type: "place", tile: M, from: "mine", to: "catalog", mode: "move" },
    );
    const d = deriveColumns(COLUMNS, s.changes);
    expect(d.team).toEqual([]);
    expect(d.mine).toHaveLength(1);
    expect(d.catalog.filter((i) => i.kind === "pending")).toHaveLength(2);
  });

  it("dedupes the same placement and ignores a drop on the same column", () => {
    const a = { type: "place", tile: A, from: "catalog", to: "mine", mode: "copy" } as const;
    expect(run(a, a).changes).toHaveLength(1);
    expect(run({ ...a, to: "catalog" }).changes).toHaveLength(0);
  });

  it("removes (not from Mine), undoes by dropping, and discards", () => {
    expect(run({ type: "remove", tile: M, from: "mine" }).changes).toHaveLength(0);
    const s = run({ type: "remove", tile: A, from: "catalog" });
    expect(deriveColumns(COLUMNS, s.changes).catalog[0]).toMatchObject({
      removal: { op: "remove" },
    });
    expect(stagingReducer(s, { type: "drop", id: "c1" }).changes).toHaveLength(0);
    expect(stagingReducer(s, { type: "discard" }).changes).toHaveLength(0);
  });

  it("relocates a pending tile and edits access, acknowledgement and manifest", () => {
    let s = run({ type: "place", tile: M, from: "mine", to: "team", mode: "copy" });
    const id = s.changes[0]?.id ?? "";
    s = stagingReducer(s, { type: "setAccess", id, access: "required" });
    s = stagingReducer(s, { type: "acknowledge", id, value: true });
    expect(s.changes[0]).toMatchObject({ access: "required", acknowledged: true });
    s = stagingReducer(s, { type: "relocate", id, to: "catalog", mode: "move" });
    expect(s.changes).toMatchObject([{ id, to: "catalog" }]);
    s = stagingReducer(s, {
      type: "setManifest",
      id,
      manifest: { summary: "s", version: "1.0.0", license: "MIT", changelog: "c" },
    });
    expect(s.changes[0]?.manifest?.license).toBe("MIT");
  });

  it("builds the request body from previews and lists blockers", () => {
    const s = run(
      { type: "place", tile: M, from: "mine", to: "catalog", mode: "copy" },
      { type: "place", tile: A, from: "catalog", to: "team", mode: "copy" },
      { type: "remove", tile: T, from: "team" },
    );
    const fields = { summary: "x", version: "1.0.0", license: "MIT", changelog: "c" };
    const item = (id: string, extra: Partial<PreviewItem>): PreviewItem => ({
      id,
      op: "add",
      name: id,
      from: "mine",
      to: "catalog",
      verdict: "caution",
      findings: [],
      findingsDigest: "dig",
      manifest: { generated: true, fields },
      refusal: null,
      ...extra,
    });
    const previews = [
      item("c1", {}),
      item("c2", { to: "team", manifest: null, verdict: "pass" }),
      item("c3", { verdict: "pass" }),
    ];
    expect(blockers(s.changes, previews)).toEqual(["c1: read the findings first"]);
    const acked = stagingReducer(s, { type: "acknowledge", id: "c1", value: true });
    expect(blockers(acked.changes, previews)).toEqual([]);
    expect(toChanges(acked.changes, previews)).toEqual([
      { id: "c1", op: "add", ref: M.ref, to: "catalog", acknowledged: "dig", manifest: fields },
      { id: "c2", op: "add", ref: A.ref, to: "team", access: "default_on" },
      { id: "c3", op: "remove", ref: T.ref },
    ]);
    expect(
      blockers(s.changes, [item("c1", { refusal: { code: "scan_block", message: "no" } })]),
    ).toContain("c1: no");
  });

  it("settles: drops what succeeded, keeps failures, turns a partly done move into a removal", () => {
    const s = run(
      { type: "place", tile: A, from: "catalog", to: "team", mode: "copy" },
      { type: "place", tile: T, from: "team", to: "catalog", mode: "move" },
      { type: "place", tile: M, from: "mine", to: "team", mode: "copy" },
    );
    const settled = stagingReducer(s, {
      type: "settle",
      results: [
        { id: "c1", ok: true, code: "installed", message: "" },
        { id: "c2", ok: false, code: "partly_done", message: "kept in Team" },
        { id: "c3", ok: false, code: "name_clash", message: "x" },
      ],
    });
    expect(settled.changes).toMatchObject([
      { id: "c2", op: "remove", ref: T.ref, to: null, from: "team" },
      { id: "c3", op: "add" },
    ]);
  });
});
