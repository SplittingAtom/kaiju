import { describe, expect, it } from "vitest";
import type { ApiResult } from "../api/client";
import type { FilesApi, FolderListing } from "./api";
import { shareCurrentVersionText, sharedCopyStatus, viewerOwnsThread } from "./shared-copy";

const SHA = "a".repeat(64);

function filesWith(listing: ApiResult<FolderListing>): FilesApi {
  return { teamId: "t", list: () => Promise.resolve(listing) } as unknown as FilesApi;
}

const entry = (path: string, sha256: string | undefined) => ({
  name: path.split("/").at(-1) ?? path,
  path,
  type: "file" as const,
  sizeBytes: 3,
  mtime: "2026-12-04T06:09:00.000Z",
  source: "synced" as const,
  area: "workspace" as const,
  sha256,
});

describe("sharedCopyStatus (KOBE-875, HI3)", () => {
  const source = { path: "trips/markets.html", sha256: SHA };

  it("is current while the file still has the shared version", async () => {
    const files = filesWith({
      ok: true,
      status: 200,
      data: { path: "trips", entries: [entry(source.path, SHA)] },
    });
    expect(await sharedCopyStatus(files, source)).toBe("current");
  });

  it("is changed when the file has another version", async () => {
    const other = "b".repeat(64);
    const files = filesWith({
      ok: true,
      status: 200,
      data: { path: "trips", entries: [entry(source.path, other)] },
    });
    expect(await sharedCopyStatus(files, source)).toBe("changed");
  });

  it("is gone when the file is no longer there", async () => {
    const files = filesWith({ ok: true, status: 200, data: { path: "trips", entries: [] } });
    expect(await sharedCopyStatus(files, source)).toBe("gone");
  });

  it("is unknown when it cannot tell", async () => {
    const failed = filesWith({
      ok: false,
      error: { status: 503, code: "sandbox_unavailable", message: "no" },
    } as ApiResult<FolderListing>);
    expect(await sharedCopyStatus(failed, source)).toBe("unknown");
  });
});

describe("shareCurrentVersionText", () => {
  it("asks the agent to share the current version of the file with share_file", () => {
    const text = shareCurrentVersionText("trips/markets.html");
    expect(text).toContain("/workspace/trips/markets.html");
    expect(text).toContain("share_file");
  });
});

describe("viewerOwnsThread", () => {
  it("is true only when the server says the caller owns the thread", () => {
    expect(viewerOwnsThread({ readOnly: false })).toBe(true);
    expect(viewerOwnsThread({ readOnly: true })).toBe(false);
    expect(viewerOwnsThread({})).toBe(false);
    expect(viewerOwnsThread(null)).toBe(false);
    expect(viewerOwnsThread(undefined)).toBe(false);
  });
});
