import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type * as Fs from "./fs.js";

/**
 * KOBE-1103 (review CR-13): a folder mode the agent cannot set is reported, never swallowed. The
 * project folder's handle is made to refuse `setMode` (as `fchmod` would with EPERM).
 */
vi.mock("./fs.js", async (importOriginal) => {
  const real = await importOriginal<typeof Fs>();
  return {
    ...real,
    openOwnedDir: async (root: string, abs: string) => {
      const folder = await real.openOwnedDir(root, abs);
      if (!folder) return folder;
      const refused = Object.assign(new Error("EPERM: operation not permitted, fchmod"), {
        code: "EPERM",
      });
      return { ...folder, setMode: () => Promise.reject(refused) };
    },
  };
});

const { applyCheckouts, relockCheckout, unlockCheckout } = await import("./checkouts.js");
const { applyPulledCheckouts } = await import("./sync/local.js");

const roots: string[] = [];
afterEach(async () => {
  for (const r of roots.splice(0)) await rm(r, { recursive: true, force: true });
});

async function workspace(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "kaiju-checkout-mode-"));
  roots.push(root);
  await mkdir(path.join(root, "projects", "acme", "src"), { recursive: true });
  return root;
}

describe("checkout folder modes that cannot be set (KOBE-1103)", () => {
  it("unlock reports the project folder, workspace-relative, with the error", async () => {
    const root = await workspace();
    const failed: [string, unknown][] = [];
    await unlockCheckout(
      root,
      "acme",
      () => false,
      (rel, err) => failed.push([rel, err]),
    );
    expect(failed.map(([rel]) => rel)).toEqual(["projects/acme"]);
    expect((failed[0]?.[1] as { code?: string }).code).toBe("EPERM");
  });

  it("relock reports the project folder too", async () => {
    const root = await workspace();
    const failed: string[] = [];
    await relockCheckout(root, "acme", (rel) => failed.push(rel));
    expect(failed).toEqual(["projects/acme"]);
  });

  it("applyCheckouts passes failures to its deps", async () => {
    const root = await workspace();
    const failed: string[] = [];
    await applyCheckouts(
      {
        root,
        executable: () => false,
        known: () => false,
        remove: async () => {},
        evict: async () => {},
        modeFailed: (rel) => failed.push(rel),
      },
      new Set(["acme"]),
      new Set(),
      false,
    );
    expect(failed).toEqual(["projects/acme"]);
  });

  it("the sync logs each failure at warn with the path and the error code only", async () => {
    const root = await workspace();
    const warn = vi.fn();
    const logger = { debug: () => {}, info: () => {}, warn };
    const state = { o: { root, logger }, known: new Map(), checkouts: new Set<string>() };
    await applyPulledCheckouts(state as never, new Set(["acme"]), false);
    expect(warn).toHaveBeenCalledWith(
      { path: "projects/acme", code: "EPERM" },
      "project checkout: folder mode not set",
    );
    expect(JSON.stringify(warn.mock.calls)).not.toContain(root);
  });
});
