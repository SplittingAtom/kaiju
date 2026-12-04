// @vitest-environment happy-dom
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeKaiju } from "../../lib/chat/testing/fake-kaiju";
import { must } from "../../lib/testing/must";
import { call } from "../../lib/chat/testing/fake/contract";
import { composer, openApp, streaming } from "./testing";

let fake: FakeKaiju;
const create = vi.fn(() => "blob:x");
const revoke = vi.fn();

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  create.mockClear();
  revoke.mockClear();
  Object.assign(URL, { createObjectURL: create, revokeObjectURL: revoke });
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  fake = new FakeKaiju();
  vi.stubGlobal("fetch", fake.fetch);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function shareFile(file: Uint8Array, status = 200, extra: Record<string, unknown> = {}) {
  const t = fake.addThread("Reports");
  const u = fake.addEntry(t, null, { role: "user", content: "make it" });
  fake.addEntry(t, u, { role: "assistant", content: [{ type: "text", text: "a" }] });
  openApp(fake, t);
  await screen.findByText("make it");
  const user = userEvent.setup();
  await user.type(await composer(), "share a report{Enter}");
  await waitFor(() => expect(fake.activeRun(t)).toBeDefined());
  const runId = must(fake.activeRun(t)).run_id;
  await streaming(fake, runId);
  const id = fake.addSharedFile(file, status);
  fake.agent.toolCall(runId, "tc1", "share_file", { path: "report.csv" });
  fake.emit(runId, "file.shared", {
    file_id: id,
    tool_call_id: "tc1",
    name: "report.csv",
    size: 2048,
    mime_type: "text/csv",
    ...extra,
  });
  return { user, id };
}

describe("the file.shared download card", () => {
  it("shows name, size and type, and downloads through the files API", async () => {
    const { user, id } = await shareFile(new Uint8Array([1, 2, 3]), 200, {
      description: "Q3 numbers",
    });
    // The tool card's header names the path too (KOBE-208): find the download card's name.
    expect(await screen.findByText("report.csv", { selector: '[class*="fileName"]' })).toBeTruthy();
    expect(screen.getByText(/2 KB/u)).toBeTruthy();
    expect(screen.getByText(/text\/csv/u)).toBeTruthy();
    expect(screen.getByText("Q3 numbers")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Download report.csv" }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    const seen = fake.requests.find((r) => r.path === `/v1/files/${id}/content`);
    expect(seen?.method).toBe("GET");
  });

  it("says so when the file is gone or was rejected", async () => {
    const { user } = await shareFile(new Uint8Array(), 404);
    await user.click(await screen.findByRole("button", { name: "Download report.csv" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/no longer available/u);
    expect(create).not.toHaveBeenCalled();
  });

  it("says so when the storage is unavailable", async () => {
    const { user } = await shareFile(new Uint8Array(), 503);
    await user.click(await screen.findByRole("button", { name: "Download report.csv" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/try again/iu);
  });
});

describe("the shared copy's source and status (KOBE-875, HI3)", () => {
  const PATH = "trips/markets.html";
  const SHARED_AT = "2026-12-04T06:09:00.000Z";
  const bytes = (text: string) => new TextEncoder().encode(text);
  const hex = async (text: string) =>
    [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes(text)))]
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");

  async function shared(fileNow: string | undefined) {
    if (fileNow !== undefined) fake.workspaceFiles.set(PATH, bytes(fileNow));
    const source = { path: PATH, rev: 2, sha256: await hex("<p>v1</p>"), shared_at: SHARED_AT };
    return shareFile(new Uint8Array([1]), 200, { source });
  }

  const shareButton = () => screen.queryByRole("button", { name: "Share the current version" });

  it("names the source file and time, and says nothing more while the file is unchanged", async () => {
    await shared("<p>v1</p>");
    expect(await screen.findByText(/Shared copy of trips\/markets\.html from/u)).toBeTruthy();
    await waitFor(() =>
      expect(fake.requests.some((r) => r.path.startsWith("/v1/workspace/files?path=trips"))).toBe(
        true,
      ),
    );
    expect(screen.queryByText(/has changed since/u)).toBeNull();
    expect(shareButton()).toBeNull();
  });

  it("says the file has changed and shares the current version through the agent", async () => {
    const { user } = await shared("<p>v2</p>");
    expect(await screen.findByText("The file has changed since this was shared.")).toBeTruthy();
    await user.click(must(shareButton()));
    await waitFor(() => {
      const sent = fake.requests.filter((r) => r.method === "POST" && /\/messages$/u.test(r.path));
      expect(JSON.stringify(sent.at(-1)?.body)).toContain(
        "Share the current version of /workspace/trips/markets.html with share_file.",
      );
    });
  });

  it("says so when the file was moved or deleted, with nothing to share", async () => {
    await shared(undefined);
    expect(await screen.findByText(/moved or deleted since/u)).toBeTruthy();
    expect(shareButton()).toBeNull();
  });

  it("does not check the file for a reader of a shared thread (not the owner)", async () => {
    fake.workspaceFiles.set(PATH, bytes("<p>v2</p>"));
    const t = fake.addThread("Shared with me");
    Object.assign(must(fake.threads.get(t)), {
      read_only: true,
      visibility: "team",
      owner_name: "Ann",
    });
    const sent = await call(fake, "POST", `/v1/threads/${t}/messages`, { content: "share it" });
    const runId = (sent.body as { run_id: string }).run_id;
    openApp(fake, t);
    await streaming(fake, runId);
    const source = { path: PATH, rev: 2, sha256: await hex("<p>v1</p>"), shared_at: SHARED_AT };
    fake.agent.toolCall(runId, "tc1", "share_file", { path: PATH });
    fake.emit(runId, "file.shared", {
      file_id: fake.addSharedFile(new Uint8Array([1]), 200),
      tool_call_id: "tc1",
      name: "markets.html",
      size: 1,
      source,
    });
    expect(await screen.findByText(/Shared copy of trips\/markets\.html from/u)).toBeTruthy();
    // The card never lists the trips folder (the owner's workspace, not the reader's).
    await new Promise((r) => setTimeout(r, 100));
    expect(fake.requests.some((r) => r.path.startsWith("/v1/workspace/files?path=trips"))).toBe(
      false,
    );
    expect(screen.queryByText(/has changed since/u)).toBeNull();
    expect(shareButton()).toBeNull();
  });

  it("shows no source line for an older share without one", async () => {
    await shareFile(new Uint8Array([1]));
    expect(await screen.findByText("report.csv", { selector: '[class*="fileName"]' })).toBeTruthy();
    expect(screen.queryByText(/Shared copy of/u)).toBeNull();
  });
});
