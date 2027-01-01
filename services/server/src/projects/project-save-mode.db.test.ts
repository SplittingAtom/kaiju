import { describe, expect, it } from "vitest";
import { withTeam } from "@kaiju/db";
import { loadAccess } from "./access.js";
import { NEW_PROJECT_SAVE_MODE } from "./save-mode.js";
import {
  audits,
  detail,
  fx,
  projectUpload,
  rows,
  sha,
  treeOf,
  workspaceUpload,
  world,
  type World,
} from "../testing/project-commits-fixture.js";

/** KOBE-1201 (Shared Folders SV5, ac-6): a project's save mode and the switch between the two. */
const url = (w: World) => `/v1/projects/${w.project.id}`;
const modeOf = async (w: World) => (await w.as.alice.get(url(w))).json.save_mode as string;

const edit = async (w: World, who: "alice" | "bob", name: string) => {
  expect((await w.as[who].post(`${url(w)}/checkout`)).status).toBe(200);
  const added = await workspaceUpload(w.as[who], `projects/${w.project.slug}`, name, "draft");
  expect(added.status, JSON.stringify(added.json)).toBe(201);
};

describe("save mode (ac-6)", () => {
  it("a new project gets the mode of NEW_PROJECT_SAVE_MODE", async () => {
    const w = await world();
    expect(await modeOf(w)).toBe(NEW_PROJECT_SAVE_MODE);
    const access = await withTeam(fx.db, w.team, (tx) =>
      loadAccess(tx, { teamId: w.team, userId: w.people.bob.id }, w.project.id),
    );
    expect(access?.saveMode).toBe(NEW_PROJECT_SAVE_MODE);
  });

  it("owners and Workspace admins switch; editors and readers do not; each switch is audited", async () => {
    const w = await world();
    const projectId = w.project.id;
    for (const who of [w.as.bob, w.as.carol]) {
      expect((await who.patch(url(w), { save_mode: "direct" })).status).toBe(403);
    }
    const direct = await w.as.alice.patch(url(w), { save_mode: "direct" });
    expect(direct.json).toMatchObject({ save_mode: "direct" });
    expect((await w.as.alice.patch(url(w), { save_mode: "direct" })).status).toBe(200);
    expect((await w.as.admin.patch(url(w), { save_mode: "review" })).status).toBe(200);
    expect(await audits(w.team, "project.save_mode_changed")).toEqual([
      { projectId, from: "review", to: "direct" },
      { projectId, from: "direct", to: "review" },
    ]);
  });

  it("is refused while anyone has uncommitted changes, naming who, and changes nothing", async () => {
    const w = await world();
    await edit(w, "alice", "a.md");
    await edit(w, "bob", "b.md");
    const refused = await w.as.alice.patch(url(w), { save_mode: "direct", name: "New name" });
    expect(refused.status).toBe(409);
    expect(refused.json).toMatchObject({
      code: "uncommitted_work",
      uncommitted_working_copies: 2,
      user_ids: expect.arrayContaining([w.people.alice.id, w.people.bob.id]),
    });
    const { rows: people } = await fx.admin.query<{ name: string }>(
      `SELECT name FROM users WHERE id = ANY($1)`,
      [[w.people.alice.id, w.people.bob.id]],
    );
    for (const { name } of people) expect(refused.json.message).toContain(name);
    expect((await w.as.alice.get(url(w))).json).toMatchObject({ save_mode: "review" });
    expect((await w.as.alice.get(url(w))).json.name).not.toBe("New name");
    expect((await w.as.bob.get(`${url(w)}/checkout`)).status).toBe(200);

    expect((await w.as.alice.post(`${url(w)}/commit`, { message: "done" })).status).toBe(200);
    const one = await w.as.alice.patch(url(w), { save_mode: "direct" });
    expect(one.json.user_ids).toEqual([w.people.bob.id]);
    expect((await w.as.bob.delete(`${url(w)}/checkout`)).status).toBe(204);
    expect((await w.as.alice.patch(url(w), { save_mode: "direct" })).status).toBe(200);
  });

  it("ends the working copies without changes, and takes no checkout or commit after", async () => {
    const w = await world();
    await projectUpload(w.as.alice, w.project.id, "a.md", "a");
    expect((await w.as.bob.post(`${url(w)}/checkout`)).status).toBe(200);
    expect((await w.as.alice.patch(url(w), { save_mode: "direct" })).status).toBe(200);
    expect((await w.as.bob.get(`${url(w)}/checkout`)).status).toBe(404);
    expect((await w.as.bob.get("/v1/me/checkouts")).json.checkouts).toEqual([]);
    expect(await audits(w.team, "project.checkout_discarded")).toEqual([
      { projectId: w.project.id, userId: w.people.bob.id, reason: "saves_directly" },
    ]);
    // Bob has no conversation in the project, so his copy of its files goes too.
    expect((await rows(w.team, w.people.bob.id, w.project.slug)).size).toBe(0);
    for (const [path, body] of [
      ["/checkout", {}],
      ["/commit", { message: "m" }],
    ] as const) {
      const res = await w.as.bob.post(`${url(w)}${path}`, body);
      expect([res.status, res.json.code]).toEqual([409, "saves_directly"]);
    }
    // Files still change: an upload is a version.
    await projectUpload(w.as.bob, w.project.id, "b.md", "b");
    await w.as.alice.patch(url(w), { save_mode: "review" });
    expect((await w.as.bob.post(`${url(w)}/checkout`)).status).toBe(200);
  });

  it("one file can be restored in a direct project, by anyone who can edit", async () => {
    const w = await world();
    const { id } = w.project;
    const first = await projectUpload(w.as.alice, id, "a.md", "one");
    await projectUpload(w.as.alice, id, "b.md", "other");
    expect((await w.as.alice.patch(url(w), { save_mode: "direct" })).status).toBe(200);
    expect((await w.as.bob.delete(`${url(w)}/files/${first.id}`)).status).toBe(204);
    const restore = (who: "bob" | "carol") =>
      w.as[who].post(`${url(w)}/commits/1/restore`, { path: "a.md" });
    expect((await restore("carol")).status).toBe(403);
    const back = await restore("bob");
    expect([back.status, back.json.status], JSON.stringify(back.json)).toEqual([200, "committed"]);
    const tree = treeOf(await detail(w.as.carol, id, back.json.seq as number));
    expect(tree).toEqual({ "a.md": sha("one"), "b.md": sha("other") });
  });

  it("a Repo keeps review", async () => {
    const w = await world();
    await fx.admin.query(`UPDATE projects SET kind = 'repo' WHERE id = $1`, [w.project.id]);
    const res = await w.as.alice.patch(url(w), { save_mode: "direct" });
    expect([res.status, res.json.code]).toEqual([409, "save_mode_fixed"]);
    expect(await modeOf(w)).toBe("review");
  });
});
