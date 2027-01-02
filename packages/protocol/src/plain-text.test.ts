import { describe, expect, it } from "vitest";
import { toPlainText } from "./plain-text.js";
import {
  commitFromProposalRequestSchema,
  commitProjectRequestSchema,
  commitProjectToolInputSchema,
  projectCommitSchema,
  restoreProjectFileRequestSchema,
  revertProjectRequestSchema,
} from "./project-commits.js";
import { projectSaveRequestSchema } from "./project-saves.js";
import {
  copyProjectRequestSchema,
  createProjectRequestSchema,
  projectSchema,
  promoteFolderRequestSchema,
  updateProjectRequestSchema,
} from "./projects.js";
import { deleteSharedFilesInputSchema, saveSharedFilesInputSchema } from "./shared-file-tools.js";

/** KOBE-1214: hidden and direction characters in what other people read. */
const HIDDEN = {
  "right-to-left override": "a\u202eb",
  isolate: "a\u2066b",
  mark: "a\u200fb",
  BOM: "a\ufeffb",
  NUL: "a\u0000b",
  escape: "a\u001b[31mb",
  "C1 control": "a\u0085b",
  "line separator": "a\u2028b",
};
/** Ordinary names in other scripts and with emoji, where joiners belong. */
const ORDINARY = ["Übersicht – 2027", "مشاهده\u200cها", "מחקר", "研究", "Team 👩\u200d💻 ✈\ufe0f"];

const SHA = "a".repeat(64);
const ID = "00000000-0000-4000-8000-000000000001";
const ok = (schema: { safeParse(v: unknown): { success: boolean } }, v: unknown) =>
  schema.safeParse(v).success;

const LINES: Record<string, (s: string) => boolean> = {
  "a new name": (name) => ok(createProjectRequestSchema, { name }),
  "a new description": (description) => ok(createProjectRequestSchema, { name: "A", description }),
  "a changed name": (name) => ok(updateProjectRequestSchema, { name }),
  "a changed description": (description) => ok(updateProjectRequestSchema, { description }),
  "the name of a shared folder from My files": (name) =>
    ok(promoteFolderRequestSchema, { path: "a", name, files_sha256: SHA }),
  "the name of a copy": (name) => ok(copyProjectRequestSchema, { name }),
  "an agent's save": (message) =>
    ok(saveSharedFilesInputSchema, {
      folder: "/workspace/projects/a",
      message,
      files: [{ path: "a.md", from: "/workspace/a.md" }],
    }),
  "an agent's delete": (message) =>
    ok(deleteSharedFilesInputSchema, {
      folder: "/workspace/projects/a",
      message,
      files: [{ path: "a.md", base_sha256: SHA }],
    }),
};
const TEXTS: Record<string, (s: string) => boolean> = {
  "a commit": (message) => ok(commitProjectRequestSchema, { message }),
  "an agent's commit": (message) => ok(commitProjectToolInputSchema, { message }),
  "a save": (message) =>
    ok(projectSaveRequestSchema, { changes: [{ op: "new_folder", path: "a" }], message }),
  "an accepted proposal": (message) =>
    ok(commitFromProposalRequestSchema, { thread_id: ID, proposal_id: ID, message }),
  "a revert": (message) => ok(revertProjectRequestSchema, { message }),
  "a restore": (message) =>
    ok(restoreProjectFileRequestSchema, { path: "a", base_sha256: null, message }),
};

describe("text other people read", () => {
  it.each(Object.entries({ ...LINES, ...TEXTS }))("%s has no hidden characters", (_what, takes) => {
    for (const [name, text] of Object.entries(HIDDEN)) expect(takes(text), name).toBe(false);
    for (const text of ORDINARY) expect(takes(text), text).toBe(true);
  });

  it("may have line breaks in a message only", () => {
    for (const [what, takes] of Object.entries(TEXTS))
      expect(takes("a\n\n\tb\r\nc"), what).toBe(true);
    for (const [what, takes] of Object.entries(LINES)) expect(takes("a\nb"), what).toBe(false);
  });

  it("is read as it was stored", () => {
    const shape = (schema: typeof projectSchema | typeof projectCommitSchema, key: string) =>
      (schema.shape as Record<string, { safeParse(v: unknown): { success: boolean } }>)[key]!;
    for (const text of Object.values(HIDDEN)) {
      expect(ok(shape(projectSchema, "name"), text)).toBe(true);
      expect(ok(shape(projectSchema, "description"), text)).toBe(true);
      expect(ok(shape(projectCommitSchema, "message"), text)).toBe(true);
    }
  });

  it("can be cleaned", () => {
    expect(toPlainText("a\u202eb\u0000c\nd\ufeff")).toBe("abc\nd");
  });
});
