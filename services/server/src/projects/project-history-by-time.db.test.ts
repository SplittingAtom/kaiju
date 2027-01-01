import { restoreFile } from "../testing/direct-save-fixture.js";
import { withTeam } from "@kaiju/db";
import { describe, expect, it } from "vitest";
import {
  KEEP_ALL_DAYS,
  KEEP_DAILY_DAYS,
  PRUNE_BATCH,
  pruneProjectHistory,
} from "../retention/project-history.js";
import type { TestBrowser } from "../testing/browser.js";
import {
  PREFIX,
  audits,
  detail,
  fx,
  objects,
  projectUpload,
  seqs,
  setHold,
  sha,
  treeOf,
  world,
  type World,
} from "../testing/project-commits-fixture.js";
import { currentTree } from "./file-versions.js";
import { writeCommit } from "./tree.js";

/**
 * KOBE-1200 (Shared Folders SV6): shared folders and projects that save directly keep every version
 * for 30 days and then the last of each UTC day for a year, without the cap. Projects in review
 * mode, the Workspace's own setting, legal holds and switching modes: what stays and what goes.
 * `now` is passed in, so each case can name its dates.
 */

const DAY = 86_400_000;
const at = (iso: string) => new Date(iso);
const after = (from: string, days: number, ms = 0) =>
  new Date(at(from).getTime() + days * DAY + ms);

async function folder(w: World): Promise<string> {
  const made = await w.as.alice.post("/v1/projects", { name: "Notes", kind: "folder" });
  expect(made.status, JSON.stringify(made.json)).toBe(201);
  return made.json.id as string;
}

/** Saves `content` as `a.md`, over what was there. */
async function saveOver(w: World, id: string, content: string): Promise<void> {
  const blobRef = `${PREFIX}teams/${w.team}/projects/${id}/blobs/${sha(content)}`;
  objects.objects.set(blobRef, Buffer.from(content));
  await withTeam(fx.db, w.team, async (tx) => {
    const tree = new Map(await currentTree(tx, w.team, id));
    tree.set("a.md", {
      path: "a.md",
      sha256: sha(content),
      blobRef,
      size: content.length,
      mime: "text/plain",
      executable: false,
    });
    await writeCommit(tx, {
      teamId: w.team,
      projectId: id,
      tree,
      author: { userId: w.people.alice.id, kind: "user" },
      message: "Save",
    });
  });
}

/** One version of `a.md` per date, in order: version n holds `v<n>`. */
async function versions(w: World, id: string, dates: readonly string[]): Promise<void> {
  for (const [i] of dates.entries()) await saveOver(w, id, `v${i + 1}`);
  for (const [i, date] of dates.entries()) {
    await fx.admin.query(
      `UPDATE project_commits SET created_at = $3 WHERE project_id = $1 AND seq = $2`,
      [id, i + 1, date],
    );
  }
}

const prune = (w: World, now: Date, maxCommits = 1000) =>
  pruneProjectHistory(fx.db, w.team, { maxCommits, now });

const setMode = async (b: TestBrowser, id: string, mode: string) => {
  const res = await b.patch(`/v1/projects/${id}`, { save_mode: mode });
  expect(res.status, JSON.stringify(res.json)).toBe(200);
};

const keepSetting = async (w: World, keep: Record<string, unknown>) => {
  const res = await w.as.admin.request("PUT", "/v1/team/storage", { history_keep: keep });
  expect(res.status, JSON.stringify(res.json)).toBe(200);
};

/** Three versions on 1 March, two on 2 March, one on 3 March. */
const THREE_DAYS = [
  "2026-03-01T09:00:00Z",
  "2026-03-01T10:00:00Z",
  "2026-03-01T17:00:00Z",
  "2026-03-02T09:00:00Z",
  "2026-03-02T17:00:00Z",
  "2026-03-03T09:00:00Z",
];

describe("every version for 30 days (ac-1)", () => {
  it("an old file overwritten many times can be restored 30 days later, past the cap", async () => {
    const w = await world();
    const id = await folder(w);
    const overwritten = "2026-06-01T09:00:00.000Z";
    await versions(w, id, [
      "2026-01-10T08:00:00Z",
      overwritten,
      "2026-06-01T09:00:01Z",
      "2026-06-01T09:00:02Z",
      "2026-06-01T09:00:03Z",
    ]);
    expect(await prune(w, after(overwritten, KEEP_ALL_DAYS), 1)).toMatchObject({ commits: 0 });
    expect(await seqs(id)).toEqual([1, 2, 3, 4, 5]);
    const back = await restoreFile(w.as.alice, id, 1, "a.md");
    expect(back.status, JSON.stringify(back.json)).toBe(200);
    expect(treeOf(await detail(w.as.alice, id, 6))).toEqual({ "a.md": sha("v1") });
  });

  it("the 30 days run from when a version was replaced, to the millisecond", async () => {
    const w = await world();
    const id = await folder(w);
    await versions(w, id, THREE_DAYS);
    // Version 1 was replaced at 10:00 on 1 March.
    expect(await prune(w, after("2026-03-01T10:00:00Z", KEEP_ALL_DAYS))).toMatchObject({
      commits: 0,
    });
    await prune(w, after("2026-03-01T10:00:00Z", KEEP_ALL_DAYS, 1));
    expect(await seqs(id)).toEqual([2, 3, 4, 5, 6]);
  });
});

describe("then the last version of each day, for a year (ac-2)", () => {
  it("keeps the last of each day, and drops it a year after it was replaced", async () => {
    const w = await world();
    const id = await folder(w);
    await versions(w, id, THREE_DAYS);
    await prune(w, at("2026-06-01T00:00:00Z"));
    expect(await seqs(id)).toEqual([3, 5, 6]);
    // Version 4 went, so version 3 was replaced by version 5, at 17:00 on 2 March.
    await prune(w, after("2026-03-02T17:00:00Z", KEEP_DAILY_DAYS));
    expect(await seqs(id)).toEqual([3, 5, 6]);
    await prune(w, after("2026-03-02T17:00:00Z", KEEP_DAILY_DAYS, 1));
    expect(await seqs(id)).toEqual([5, 6]);
    // The current version never goes, however old.
    await prune(w, at("2036-01-01T00:00:00Z"));
    expect(await seqs(id)).toEqual([6]);
    expect(treeOf(await detail(w.as.alice, id, 6))).toEqual({ "a.md": sha("v6") });
  });

  it("a day is a UTC day", async () => {
    const w = await world();
    const id = await folder(w);
    await versions(w, id, [
      "2026-03-01T00:00:00.000Z",
      "2026-03-01T23:59:59.999Z",
      "2026-03-02T00:00:00.000Z",
      "2026-03-02T23:59:59.999Z",
      "2026-03-03T00:00:00.000Z",
    ]);
    await prune(w, at("2026-06-01T00:00:00Z"));
    expect(await seqs(id)).toEqual([2, 4, 5]);
  });

  it("a project that saves directly follows the same rule; audited, current files untouched (ac-5)", async () => {
    const w = await world();
    const { id } = w.project;
    await fx.admin.query(`UPDATE projects SET save_mode = 'direct' WHERE id = $1`, [id]);
    await versions(w, id, THREE_DAYS);
    const before = await w.as.carol.get(`/v1/projects/${id}/files`);
    await prune(w, at("2026-06-01T00:00:00Z"), 1);
    expect(await seqs(id)).toEqual([3, 5, 6]);
    expect((await w.as.carol.get(`/v1/projects/${id}/files`)).json).toEqual(before.json);
    expect(await audits(w.team, "project.history_pruned")).toEqual([
      { projectId: id, commits: 3, treeEntries: 3, blobsQueued: 3, rule: "time" },
    ]);
  });
});

describe("what keeps less or stops it (ac-3, ac-4)", () => {
  it("a Workspace setting that keeps less applies; one that keeps more changes nothing", async () => {
    const w = await world();
    const id = await folder(w);
    await versions(w, id, THREE_DAYS);
    const now = at("2026-03-04T12:00:00Z");
    await keepSetting(w, { mode: "days", n: 2 });
    await prune(w, now);
    expect(await seqs(id)).toEqual([5, 6]);
    await keepSetting(w, { mode: "commits", n: 1 });
    await prune(w, now);
    expect(await seqs(id)).toEqual([6]);
    expect((await audits(w.team, "project.history_pruned")).map((t) => t.rule)).toEqual([
      "days",
      "commits",
    ]);

    const other = await folder(w);
    await versions(w, other, THREE_DAYS);
    await keepSetting(w, { mode: "days", n: 3000 });
    await prune(w, at("2026-06-01T00:00:00Z"));
    expect(await seqs(other)).toEqual([3, 5, 6]);
  });

  it("a legal hold stops all of it", async () => {
    const w = await world();
    const id = await folder(w);
    await versions(w, id, THREE_DAYS);
    await setHold(w.team, w.admin.id, true);
    expect(await prune(w, at("2028-01-01T00:00:00Z"))).toMatchObject({ commits: 0 });
    expect(await seqs(id)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("a project in review mode keeps its newest versions, whatever their age", async () => {
    const w = await world();
    const { id } = w.project;
    await versions(w, id, THREE_DAYS);
    const now = at("2036-01-01T00:00:00Z");
    expect(await prune(w, now, 6)).toMatchObject({ commits: 0 });
    await prune(w, now, 4);
    expect(await seqs(id)).toEqual([3, 4, 5, 6]);
  });
});

describe("switching modes", () => {
  it("either way, for 30 days a version goes only if both rules let it go", async () => {
    const w = await world();
    const { id } = w.project;
    await versions(w, id, THREE_DAYS);
    const today = new Date();
    const later = new Date(today.getTime() + (KEEP_ALL_DAYS + 1) * DAY);

    // To direct: the newest 4 stay for now; of the rest, 3 is the last of its day.
    await setMode(w.as.alice, id, "direct");
    await prune(w, today, 4);
    expect(await seqs(id)).toEqual([3, 4, 5, 6]);

    // And back: the cap of 1 would take 3, 4 and 5; by time 3 and 5 stay.
    await setMode(w.as.alice, id, "review");
    await prune(w, today, 1);
    expect(await seqs(id)).toEqual([3, 5, 6]);

    // 30 days on, the rule of its mode alone.
    await prune(w, later, 1);
    expect(await seqs(id)).toEqual([6]);
  });

  it("a project switched to direct is thinned 30 days later", async () => {
    const w = await world();
    const { id } = w.project;
    await versions(w, id, THREE_DAYS);
    await setMode(w.as.alice, id, "direct");
    await prune(w, new Date());
    expect(await seqs(id)).toEqual([1, 2, 3, 4, 5, 6]);
    await prune(w, new Date(Date.now() + (KEEP_ALL_DAYS + 1) * DAY));
    expect(await seqs(id)).toEqual([3, 5, 6]);
  });
});

describe("dropping versions in the middle", () => {
  it("a version is compared with the kept one before it, not with nothing", async () => {
    const w = await world();
    const id = await folder(w);
    await projectUpload(w.as.alice, id, "keep.md", "K");
    for (const n of [1, 2, 3]) await saveOver(w, id, `v${n}`);
    await fx.admin.query(
      `UPDATE project_commits
          SET created_at = '2026-03-01T00:00:00Z'::timestamptz
                           + CASE WHEN seq = 1 THEN interval '0' ELSE interval '1 day' END
                           + seq * interval '1 minute'
        WHERE project_id = $1`,
      [id],
    );
    await prune(w, at("2026-06-01T00:00:00Z"));
    expect(await seqs(id)).toEqual([1, 4]);
    const d = await detail(w.as.alice, id, 4);
    expect(d.diff.map((e) => [e.change, e.path])).toEqual([["added", "a.md"]]);
  });
});

describe("bounded work", () => {
  it("drops in batches, oldest first, stops when told to, and the next pass goes on", async () => {
    const w = await world();
    const id = await folder(w);
    await projectUpload(w.as.alice, id, "a.md", "v1");
    const extra = PRUNE_BATCH + 200;
    // One day's saves, all with the same files.
    await fx.admin.query(
      `INSERT INTO project_commits (team_id, project_id, seq, author_user_id, author_kind, message,
                                    file_count, bytes, created_at)
       SELECT team_id, project_id, 1 + n, author_user_id, 'user', 'save', file_count, bytes,
              '2026-03-01T00:00:00Z'::timestamptz + n * interval '1 second'
         FROM project_commits, generate_series(1, $2::int) n WHERE project_id = $1 AND seq = 1`,
      [id, extra],
    );
    await fx.admin.query(
      `UPDATE projects SET head_commit_id =
         (SELECT id FROM project_commits WHERE project_id = $1 AND seq = $2) WHERE id = $1`,
      [id, 1 + extra],
    );
    await fx.admin.query(
      `UPDATE project_commits SET created_at = '2026-03-01T00:00:00Z' WHERE project_id = $1 AND seq = 1`,
      [id],
    );
    const now = at("2026-06-01T00:00:00Z");
    let asked = 0;
    const stopped = await pruneProjectHistory(fx.db, w.team, {
      maxCommits: 1000,
      now,
      stop: () => (asked += 1) > 2,
    });
    expect(stopped).toMatchObject({ projects: 1, commits: PRUNE_BATCH });
    expect((await seqs(id))[0]).toBe(PRUNE_BATCH + 1);
    expect(await prune(w, now)).toMatchObject({ projects: 1, commits: 200 });
    expect(await seqs(id)).toEqual([1 + extra]);
  });
});

describe("storage counters", () => {
  it("are counted again for a project saved to lately", async () => {
    const w = await world();
    const id = await folder(w);
    await projectUpload(w.as.alice, id, "a.md", "one");
    await projectUpload(w.as.alice, id, "b.md", "two");
    const counters = async () =>
      (
        await fx.admin.query(`SELECT live_objects, history_objects FROM projects WHERE id = $1`, [
          id,
        ])
      ).rows[0] as unknown;
    const right = await counters();
    await fx.admin.query(`UPDATE projects SET live_objects = 99 WHERE id = $1`, [id]);
    await prune(w, new Date());
    expect(await counters()).toEqual(right);
  });
});
