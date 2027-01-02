import { expect } from "vitest";
import { sql, withTeam } from "@kaiju/db";
import type { ProjectSaveChange } from "@kaiju/protocol";
import { RawBody, type TestBrowser } from "./browser.js";
import { browserFor, fx, sha, world, type World } from "./project-commits-fixture.js";

/** Helpers of the direct save suites (KOBE-1202), on top of `project-commits-fixture.ts`. */

export interface FolderWorld extends World {
  /** A contributor nobody named: an editor of the folder by default. */
  readonly dave: TestBrowser;
  readonly daveId: string;
  readonly folder: { readonly id: string; readonly slug: string };
}

export const setRole = (team: string, userId: string, role: string) =>
  fx.admin.query(`UPDATE team_members SET role = $3 WHERE team_id = $1 AND user_id = $2`, [
    team,
    userId,
    role,
  ]);

export async function folderWorld(): Promise<FolderWorld> {
  const w = await world();
  const person = await fx.person("dave");
  await fx.addMember(w.team, person);
  await fx.activate(person, w.team);
  await setRole(w.team, person.id, "contributor");
  const made = await w.as.alice.post("/v1/projects", { name: "Research", kind: "folder" });
  expect(made.status, JSON.stringify(made.json)).toBe(201);
  const folder = made.json as { id: string; slug: string };
  return { ...w, dave: browserFor(person, w.team), daveId: person.id, folder };
}

export const stage = (b: TestBrowser, id: string, path: string, content: string | Buffer) => {
  const bytes = Buffer.from(content);
  return b.request(
    "POST",
    `/v1/projects/${id}/uploads?${new URLSearchParams({ path }).toString()}`,
    new RawBody(bytes, "application/octet-stream"),
    { "content-length": String(bytes.length) },
  );
};

export async function staged(b: TestBrowser, id: string, path: string, content: string | Buffer) {
  const res = await stage(b, id, path, content);
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  return {
    from: "upload" as const,
    ...(res.json as { upload_id: string; sha256: string; size_bytes: number }),
  };
}

export const saveAll = (
  b: TestBrowser,
  id: string,
  changes: readonly ProjectSaveChange[],
  message?: string,
) => b.post(`/v1/projects/${id}/save`, { changes, ...(message === undefined ? {} : { message }) });

/** Uploads `content` and saves it at `path`; `base` is what the saver opened (null: a new file). */
export async function put(
  b: TestBrowser,
  id: string,
  path: string,
  content: string | Buffer,
  base: string | null = null,
) {
  const upload = await staged(b, id, path, content);
  const base_sha256 = base === null ? null : sha(base);
  return saveAll(b, id, [{ op: "put", path, base_sha256, content: upload }]);
}

/** The files now, by path, as the list gives them. */
export async function filesOf(b: TestBrowser, id: string): Promise<Record<string, string>> {
  const res = await b.get(`/v1/projects/${id}/files`);
  expect(res.status, JSON.stringify(res.json)).toBe(200);
  const { files } = res.json as { files: { path: string; sha256: string }[] };
  return Object.fromEntries(files.map((f) => [f.path, f.sha256]));
}

export async function waitingFor(n: number): Promise<void> {
  await expect
    .poll(
      async () =>
        (
          await fx.admin.query<{ n: number }>(
            `SELECT count(DISTINCT l.pid)::int AS n FROM pg_locks l
               JOIN pg_stat_activity a ON a.pid = l.pid
              WHERE NOT l.granted AND a.datname = current_database()`,
          )
        ).rows[0]?.n,
      { timeout: 5_000, interval: 20 },
    )
    .toBe(n);
}

/**
 * Holds the project's row lock while the writes queue up in this order, each past its own checks;
 * then does `meanwhile` and lets them through.
 */
export async function queued<T>(
  team: string,
  projectId: string,
  writes: readonly (() => Promise<T>)[],
  meanwhile: () => Promise<unknown> = () => Promise.resolve(),
): Promise<T[]> {
  const { running } = await withTeam(fx.db, team, async (tx) => {
    await tx.execute(
      sql`SELECT 1 FROM projects WHERE team_id = ${team} AND id = ${projectId} FOR UPDATE`,
    );
    const started: Promise<T>[] = [];
    for (const write of writes) {
      started.push(write());
      await waitingFor(started.length);
    }
    await meanwhile();
    return { running: started };
  });
  return Promise.all(running);
}

/** Deletes a file in one save, naming the version there now. */
export const removeFile = async (b: TestBrowser, id: string, path: string) =>
  saveAll(b, id, [{ op: "delete", path, base_sha256: (await filesOf(b, id))[path] ?? sha("") }]);

/** One file back to its version at `seq`, by a member who sees what is there now. */
export const restoreFile = async (b: TestBrowser, id: string, seq: number, path: string) =>
  b.post(`/v1/projects/${id}/commits/${seq}/restore`, {
    path,
    base_sha256: (await filesOf(b, id))[path] ?? null,
  });

/** Everything back to `seq`, by a member who sees the newest version. */
export async function revertAll(b: TestBrowser, id: string, seq: number) {
  const { commits } = (await b.get(`/v1/projects/${id}/commits`)).json as {
    commits: { seq: number }[];
  };
  return b.post(`/v1/projects/${id}/commits/${seq}/revert`, { head_seq: commits[0]?.seq });
}
