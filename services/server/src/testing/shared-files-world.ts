import { createHash, randomBytes, randomUUID } from "node:crypto";
import { expect } from "vitest";
import { CAPABILITY_PROJECTS, CAPABILITY_SHARED_FILE_TOOLS } from "@kaiju/protocol";
import type { ServerToSandboxFrame } from "@kaiju/protocol/sandbox-wire";
import { approvalKeyring } from "../approvals/index.js";
import { createApp } from "../app.js";
import { delegationEnv } from "../kaiju-mcp/delegation.js";
import { RawBody, TestBrowser } from "../testing/browser.js";
import {
  EventStreamFixture,
  PUBLIC_URL,
  must,
  type Person,
} from "../testing/event-stream-fixture.js";
import { FakeSandbox, FakeSandboxAuth, isFake, sandboxListener } from "../testing/fake-sandbox.js";
import { MemoryObjects } from "../testing/memory-objects.js";
import { createWorkspaceSync, type WorkspaceSync } from "../workspace-sync/index.js";

/**
 * A member's conversation with a shared folder attached and its agent's sandbox on the wire, for the
 * tests of `save_shared_files` and `delete_shared_files` (KOBE-1211, KOBE-1212). Not shipped.
 */
export const fx = new EventStreamFixture();
export const auth = new FakeSandboxAuth();
export const objects = new MemoryObjects();
export const PREFIX = "kaiju/";
const JSON_TYPE = "application/json";
export const silent = { error: () => {}, warn: () => {}, info: () => {} };
export const sandboxes: FakeSandbox[] = [];
let listener: Awaited<ReturnType<typeof sandboxListener>>;
let sync: WorkspaceSync;
let app: ReturnType<typeof createApp>;

export async function setup(): Promise<void> {
  await fx.setup([{}], () => ({
    blobs: { objects, prefix: PREFIX },
    approvalKeys: approvalKeyring("approval-key-for-tests-".padEnd(48, "k")),
    approvals: { pollMs: 50 },
    sandboxWire: {
      sweep: false,
      tuning: { batchWindowMs: 20, resultPollMs: 200, lostGraceMs: 0, helloTimeoutMs: 1_000 },
    },
  }));
  sync = createWorkspaceSync({
    db: fx.db,
    objects,
    prefix: PREFIX,
    limits: { maxFileBytes: 4 * 1024 * 1024, maxWorkspaceBytes: 16 * 1024 * 1024, maxFiles: 300 },
    log: silent,
  });
  fx.replica(0).deps.projectMounts.use(sync);
  app = createApp(fx.replica(0).deps, {
    workspaceFiles: { sync, waker: { wake: () => Promise.resolve() } },
  });
  listener = await sandboxListener(fx.replica(0).deps, auth);
}

export async function teardown(): Promise<void> {
  for (const s of sandboxes) s.close();
  await listener.close();
  await fx.teardown();
}

export const sha = (s: string) => createHash("sha256").update(s).digest("hex");

export function browserFor(p: Person, team: string): TestBrowser {
  const b = new TestBrowser(app, PUBLIC_URL);
  for (const [k, v] of p.browser.cookies) b.cookies.set(k, v);
  b.team = team;
  return b;
}

/** Every route and middleware of the app, for a test that tries them all. */
export const appRoutes = () => app.routes;

/** A request as the Kaiju tools make one: the member's delegated session in their own run. */
export async function asAgent(
  as: { readonly team: string; readonly userId: string; readonly runId: string },
  method: string,
  path: string,
  body?: object,
): Promise<{ readonly status: number; readonly json: any }> {
  const { rows } = await fx.admin.query<{ thread_id: string }>(
    `SELECT thread_id FROM runs WHERE id = $1`,
    [as.runId],
  );
  const raw = body instanceof RawBody ? body : new RawBody(JSON.stringify(body ?? {}), JSON_TYPE);
  const bytes = Buffer.from(raw.content);
  const res = await app.request(
    `${PUBLIC_URL}${path}`,
    {
      method,
      headers: {
        "content-type": raw.contentType,
        "content-length": String(bytes.length),
        "x-kaiju-team": as.team,
      },
      ...(method === "GET" ? {} : { body: bytes }),
    },
    delegationEnv({
      userId: as.userId,
      teamId: as.team,
      runId: as.runId,
      threadId: must(rows[0], "run").thread_id,
      toolCallId: "call-1",
    }),
  );
  const text = await res.text();
  return { status: res.status, json: text === "" ? null : (JSON.parse(text) as unknown) };
}

export interface Place {
  readonly id: string;
  readonly slug: string;
}
export interface World {
  readonly team: string;
  readonly admin: Person;
  readonly adminAs: TestBrowser;
  readonly owner: Person;
  readonly as: TestBrowser;
  readonly runId: string;
  readonly threadId: string;
  readonly folder: Place;
  readonly sandboxId: string;
  readonly token: string;
}

export async function upload(b: TestBrowser, folder: string, name: string, content: string) {
  const boundary = `----kaiju${randomBytes(6).toString("hex")}`;
  const path =
    folder === ""
      ? ""
      : `--${boundary}\r\nContent-Disposition: form-data; name="path"\r\n\r\n${folder}\r\n`;
  const bytes = Buffer.from(
    `${path}--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\n` +
      `Content-Type: text/plain\r\n\r\n${content}\r\n--${boundary}--\r\n`,
  );
  const res = await b.request(
    "POST",
    "/v1/workspace/files",
    new RawBody(bytes, `multipart/form-data; boundary=${boundary}`),
    { "content-length": String(bytes.length) },
  );
  expect(res.status, JSON.stringify(res.json)).toBe(201);
}

/** The Files panel's save of a file in My files. */
export async function edit(b: TestBrowser, path: string, before: string, content: string) {
  const q = new URLSearchParams({ path, base_sha256: sha(before) });
  const res = await b.request(
    "PUT",
    `/v1/workspace/file?${q.toString()}`,
    new RawBody(Buffer.from(content), "text/plain"),
    { "content-length": String(Buffer.byteLength(content)) },
  );
  expect(res.status, JSON.stringify(res.json)).toBe(200);
}

/** A member's own save of a shared file, as the editor sends it. */
export async function memberSaves(
  b: TestBrowser,
  id: string,
  path: string,
  content: string,
  base: string | null,
) {
  const bytes = Buffer.from(content);
  const up = await b.request(
    "POST",
    `/v1/projects/${id}/uploads?${new URLSearchParams({ path }).toString()}`,
    new RawBody(bytes, "application/octet-stream"),
    { "content-length": String(bytes.length) },
  );
  expect(up.status, JSON.stringify(up.json)).toBe(201);
  const res = await b.post(`/v1/projects/${id}/save`, {
    changes: [
      {
        op: "put",
        path,
        base_sha256: base === null ? null : sha(base),
        content: { from: "upload", ...(up.json as object) },
      },
    ],
  });
  expect(res.status, JSON.stringify(res.json)).toBe(200);
}

export const setRole = (team: string, userId: string, role: string) =>
  fx.admin.query(`UPDATE team_members SET role = $3 WHERE team_id = $1 AND user_id = $2`, [
    team,
    userId,
    role,
  ]);

/**
 * A contributor whose conversation has the folder `Research` attached, holding `plan.md` (P1) and
 * `old.md` (O1); in My files: `drafts/plan.md` (P2).
 */
export async function world(): Promise<World> {
  const admin = await fx.person(`a${randomBytes(2).toString("hex")}`);
  const owner = await fx.person(`m${randomBytes(2).toString("hex")}`);
  const team = await fx.team(`sf-${randomBytes(3).toString("hex")}`, admin, [owner]);
  await setRole(team, owner.id, "contributor");
  const adminAs = browserFor(admin, team);
  const as = browserFor(owner, team);
  const folder = await place(adminAs, { name: "Research", kind: "folder" });
  await memberSaves(adminAs, folder.id, "plan.md", "P1", null);
  await memberSaves(adminAs, folder.id, "old.md", "O1", null);
  const runId = await fx.run(team, owner);
  const { rows } = await fx.admin.query<{ thread_id: string }>(
    `SELECT thread_id FROM runs WHERE team_id = $1 AND id = $2`,
    [team, runId],
  );
  const threadId = must(rows[0], "run").thread_id;
  await attach(as, threadId, folder.id);
  await upload(as, "drafts", "plan.md", "P2");
  const sandboxId = randomUUID();
  return {
    team,
    admin,
    adminAs,
    owner,
    as,
    runId,
    threadId,
    folder,
    sandboxId,
    token: auth.issue({ sandboxId, teamId: team, userId: owner.id }),
  };
}

export async function place(b: TestBrowser, body: Record<string, unknown>): Promise<Place> {
  const res = await b.post("/v1/projects", body);
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  return res.json as Place;
}

export async function attach(b: TestBrowser, threadId: string, folderId: string) {
  const res = await b.request("PUT", `/v1/threads/${threadId}/folders/${folderId}`, {});
  expect(res.status, JSON.stringify(res.json)).toBeLessThan(300);
}

export async function started(
  w: World,
  caps = [CAPABILITY_PROJECTS, CAPABILITY_SHARED_FILE_TOOLS],
) {
  const sb = await FakeSandbox.connect(listener.url, w.token);
  if (!isFake(sb)) throw new Error(`upgrade refused: ${sb.status}`);
  sandboxes.push(sb);
  sb.hello(w.sandboxId, [], undefined, caps);
  await sb.ready();
  const res = await fx
    .replica(0)
    .deps.sandboxWire.router.startRun(
      { teamId: w.team, userId: w.owner.id },
      { runId: w.runId, threadId: w.threadId, message: "hi" },
    );
  expect(res).toEqual({ ok: true });
  return sb;
}

export type Input = Record<string, unknown>;
export type Result = Extract<ServerToSandboxFrame, { type: "shared_files.result" }>;
export const mount = (p: Place) => `/workspace/projects/${p.slug}`;
let seq = 0;

export const saving = (w: World, more: Input = {}): Input => ({
  folder: mount(w.folder),
  message: "Update the plan",
  files: [{ path: "plan.md", from: "/workspace/drafts/plan.md", base_sha256: sha("P1") }],
  ...more,
});
export const deleting = (w: World, more: Input = {}): Input => ({
  folder: mount(w.folder),
  message: "Tidy up",
  files: [{ path: "old.md", base_sha256: sha("O1") }],
  ...more,
});

export async function check(sb: FakeSandbox, w: World, id: string, tool: string, input: Input) {
  const request_id = `c${seq++}`;
  sb.send({
    v: 1,
    type: "policy.check",
    request_id,
    run_id: w.runId,
    thread_id: w.threadId,
    tool_call_id: id,
    tool,
    input,
  });
  return sb.until(() => sb.frames("policy.result").find((r) => r.request_id === request_id), 5000);
}

export function change(sb: FakeSandbox, w: World, id: string, tool: string, input: Input) {
  const request_id = `s${seq++}`;
  sb.send({
    v: 1,
    type: "shared_files.change",
    request_id,
    run_id: w.runId,
    thread_id: w.threadId,
    tool_call_id: id,
    tool,
    input,
  } as never);
  const now = () =>
    sb.frames("shared_files.result").find((r) => r.request_id === request_id) as Result | undefined;
  return { now, result: () => sb.until(now, 10_000) };
}

/** The whole call as the sandbox makes it: the policy check, then the frame. */
export async function call(
  sb: FakeSandbox,
  w: World,
  tool: string,
  input: Input,
  id = `t${seq++}`,
) {
  const decision = await check(sb, w, id, tool, input);
  expect(decision.decision, JSON.stringify(decision)).toBe("allow");
  return { id, ...change(sb, w, id, tool, input) };
}
export const save = (sb: FakeSandbox, w: World, input = saving(w)) =>
  call(sb, w, "save_shared_files", input);
export const remove = (sb: FakeSandbox, w: World, input = deleting(w)) =>
  call(sb, w, "delete_shared_files", input);

export const q = async <T>(text: string, params: unknown[]) =>
  (await fx.admin.query(text, params)).rows as T[];

export interface Approval {
  readonly id: string;
  readonly tool: string;
  readonly risk: string;
  readonly status: string;
  readonly input: Record<string, any>;
}
export const approvals = async (team: string): Promise<Approval[]> =>
  (
    await q<Omit<Approval, "input"> & { input_canonical: string }>(
      `SELECT id, tool, risk, status, input_canonical FROM approvals WHERE team_id = $1 ORDER BY created_at`,
      [team],
    )
  ).map(({ input_canonical, ...r }) => ({
    ...r,
    input: JSON.parse(input_canonical) as Record<string, any>,
  }));

export const waiting = (w: World) =>
  eventually(async () => (await approvals(w.team)).find((a) => a.status === "pending"));

export async function decide(w: World, approval: Approval, decision: "allow" | "deny") {
  const res = await w.as.post(`/v1/approvals/${approval.id}`, { decision });
  expect(res.status, JSON.stringify(res.json)).toBe(200);
}

export async function eventually<T>(
  fn: () => Promise<T | undefined | false>,
  ms = 8000,
): Promise<T> {
  let found: T | undefined | false;
  await expect
    .poll(async () => ((found = await fn()), found !== undefined && found !== false), {
      timeout: ms,
      interval: 30,
    })
    .toBe(true);
  return found as T;
}

/** Path to content hash, as the folder is now. */
export async function filesOf(w: World, id = w.folder.id): Promise<Record<string, string>> {
  const rows = await q<{ path: string; sha256: string }>(
    `SELECT path, sha256 FROM project_files WHERE project_id = $1 ORDER BY path`,
    [id],
  );
  return Object.fromEntries(rows.map((r) => [r.path, r.sha256]));
}
export const versions = (id: string) =>
  q<{ seq: number; author_kind: string; thread_id: string; run_id: string; message: string }>(
    `SELECT seq, author_kind, thread_id, run_id, message FROM project_commits
      WHERE project_id = $1 ORDER BY seq`,
    [id],
  );
export const BEFORE = { "old.md": sha("O1"), "plan.md": sha("P1") };
