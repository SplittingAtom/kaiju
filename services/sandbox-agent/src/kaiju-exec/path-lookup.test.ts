import { describe, expect, it } from "vitest";
import { findExisting, readCandidates, resolveToCwd } from "./path-lookup.js";

const enoent = () => Object.assign(new Error("ENOENT: no such file"), { code: "ENOENT" });

describe("path lookup (Pi 1.11)", () => {
  it("resolves paths as written: a leading @ and Unicode spaces stay", () => {
    expect(resolveToCwd("@types/a.d.ts", "/workspace")).toBe("/workspace/@types/a.d.ts");
    expect(resolveToCwd("a\u3000b.md", "/workspace")).toBe("/workspace/a\u3000b.md");
    expect(resolveToCwd("~/x", "/workspace", "/home/u")).toBe("/home/u/x");
    expect(resolveToCwd("file:///tmp/a%20b", "/workspace")).toBe("/tmp/a b");
  });

  it("lists the written spelling first, then Pi's variants, without repeats", () => {
    expect(readCandidates("plain.txt", "/w").map((c) => c.absolutePath)).toEqual(["/w/plain.txt"]);
    expect(readCandidates("Shot 1 PM.png", "/w").map((c) => c.absolutePath)).toEqual([
      "/w/Shot 1 PM.png",
      "/w/Shot 1\u202fPM.png",
    ]);
    expect(readCandidates("d'x", "/w").map((c) => c.absolutePath)).toEqual([
      "/w/d'x",
      "/w/d\u2019x",
    ]);
    expect(readCandidates("a\u3000b", "/w").map((c) => c.absolutePath)).toEqual([
      "/w/a\u3000b",
      "/w/a b",
    ]);
  });

  it("takes the first spelling that names an entry and stops on another failure", async () => {
    const candidates = readCandidates("d'x", "/w");
    const seen: string[] = [];
    const found = await findExisting(
      candidates,
      async (p) => {
        seen.push(p);
        if (p === "/w/d'x") throw enoent();
        return true;
      },
      undefined,
    );
    expect(found).toMatchObject({ kind: "found", candidate: { absolutePath: "/w/d\u2019x" } });
    expect(seen).toEqual(["/w/d'x", "/w/d\u2019x"]);
    const failed = await findExisting(
      candidates,
      () => Promise.reject(Object.assign(new Error("denied"), { code: "EACCES" })),
      undefined,
    );
    expect(failed).toMatchObject({ kind: "failed", candidate: { absolutePath: "/w/d'x" } });
    const missing = await findExisting(candidates, () => Promise.reject(enoent()), undefined);
    expect(missing).toMatchObject({ kind: "missing", candidate: { absolutePath: "/w/d'x" } });
  });

  it("asks nothing for a single spelling, and stops once aborted", async () => {
    const one = await findExisting(
      readCandidates("a", "/w"),
      () => Promise.reject(enoent()),
      undefined,
    );
    expect(one.kind).toBe("unchecked");
    const controller = new AbortController();
    controller.abort();
    await expect(
      findExisting(readCandidates("d'x", "/w"), async () => true, controller.signal),
    ).rejects.toThrow("Operation aborted");
  });
});
