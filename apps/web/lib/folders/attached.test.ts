/** KOBE-1209: what is attached, read once per place, and the folders of a new conversation. */
import { describe, expect, it, vi } from "vitest";
import type { ApiResult } from "../api/client";
import type { Project } from "../projects/api";
import { createAttachedApi, type AttachedApi, type AttachedFolders } from "./attached-api";
import { AttachedFoldersStore } from "./attached-store";
import { draftConversationFolders } from "./conversation-folders";
import { NewDraftStore } from "../chat/new-drafts";

const PLACE = { kind: "thread", id: "t-1" } as const;
const answer = (...names: string[]): ApiResult<AttachedFolders> => ({
  ok: true,
  status: 200,
  data: {
    limit: 10,
    folders: names.map((name) => ({
      id: name,
      slug: name,
      name,
      description: "",
      archivedAt: null,
      sources: ["conversation"],
    })),
  },
});
const refused: ApiResult<never> = {
  ok: false,
  error: { status: 409, code: "folder_limit", message: "Full." },
};
const fakeApi = (over: Partial<AttachedApi>): AttachedApi => ({
  list: vi.fn().mockResolvedValue(answer()),
  attach: vi.fn().mockResolvedValue(answer()),
  detach: vi.fn().mockResolvedValue(answer()),
  mark: vi.fn(),
  unmark: vi.fn(),
  room: vi.fn(),
  ...over,
});
const names = (store: AttachedFoldersStore) => store.get(PLACE).folders.map((f) => f.name);

describe("AttachedFoldersStore", () => {
  it("reads a place once for all who show it, and forgets it after the last", async () => {
    const list = vi.fn().mockResolvedValue(answer("a"));
    const store = new AttachedFoldersStore(fakeApi({ list }));
    const [one, two] = [store.watch(PLACE), store.watch(PLACE)];
    await vi.waitFor(() => expect(names(store)).toEqual(["a"]));
    expect(list).toHaveBeenCalledTimes(1);
    one();
    expect(names(store)).toEqual(["a"]);
    two();
    store.reload();
    expect(list).toHaveBeenCalledTimes(1);
    expect(store.get(PLACE).status).toBe("loading");
  });

  it("drops the answer of a read that started before a change", async () => {
    let late: (res: ApiResult<AttachedFolders>) => void = () => undefined;
    const list = vi.fn(() => new Promise<ApiResult<AttachedFolders>>((done) => (late = done)));
    const attach = vi.fn().mockResolvedValue(answer("a", "b"));
    const store = new AttachedFoldersStore(fakeApi({ list, attach }));
    store.watch(PLACE);
    expect(await store.change(PLACE, "b", true)).toBeUndefined();
    late(answer("a"));
    await Promise.resolve();
    expect(names(store)).toEqual(["a", "b"]);
  });

  it("answers why it was refused, and reads the list again; a failed read keeps the last one", async () => {
    const list = vi
      .fn()
      .mockResolvedValueOnce(answer("a"))
      .mockResolvedValueOnce(answer("b"))
      .mockResolvedValue(refused);
    const store = new AttachedFoldersStore(
      fakeApi({ list, attach: vi.fn().mockResolvedValue(refused) }),
    );
    store.watch(PLACE);
    await vi.waitFor(() => expect(names(store)).toEqual(["a"]));
    expect((await store.change(PLACE, "c", true))?.message).toBe("Full.");
    await vi.waitFor(() => expect(names(store)).toEqual(["b"]));
    store.reload();
    await vi.waitFor(() => expect(list).toHaveBeenCalledTimes(3));
    expect(store.get(PLACE)).toMatchObject({ status: "ready" });
    expect(names(store)).toEqual(["b"]);
  });
});

describe("a new conversation's folders", () => {
  const folder = (id: string, over: Partial<Project> = {}) =>
    ({ id, slug: id, name: id, archivedAt: null, kind: "folder", ...over }) as Project;
  const all = [folder("a", { attachToNew: true }), folder("b"), folder("c", { attachToNew: true })];

  it("are the marked ones not taken off, those attached here and the project's", () => {
    const drafts = new NewDraftStore();
    drafts.setFolder("new", "a", false, true);
    drafts.setFolder("new", "b", true, false);
    const project = [{ ...folder("c"), description: "", sources: ["project"] as const }];
    expect(
      draftConversationFolders(all, drafts.get("new"), project).map((f) => [f.id, f.sources]),
    ).toEqual([
      ["b", ["conversation"]],
      ["c", ["marked", "project"]],
    ]);
    drafts.setFolder("new", "a", true, true);
    expect(drafts.get("new")).toMatchObject({ added: ["b"], removed: [] });
  });

  it("stay off once taken off, also when the folder is marked afterwards", () => {
    const drafts = new NewDraftStore();
    drafts.setFolder("new", "b", true, false);
    drafts.setFolder("new", "b", false, false);
    const marked = all.map((f) => ({ ...f, attachToNew: true }));
    expect(draftConversationFolders(marked, drafts.get("new"), []).map((f) => f.id)).toEqual([
      "a",
      "c",
    ]);
  });
});

it("words the refusals that the server writes for other places", async () => {
  const fetchFn = vi.fn(async () =>
    Response.json(
      { code: "not_found", message: "No shared folder with that id." },
      { status: 404 },
    ),
  );
  const res = await createAttachedApi("t", fetchFn as unknown as typeof fetch).attach(PLACE, "x");
  expect(res.ok ? "" : res.error.message).toBe("That shared folder is no longer there.");
});
