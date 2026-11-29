// @vitest-environment happy-dom
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeKaiju } from "../../lib/chat/testing/fake-kaiju";
import { WORKSPACE_STATE_EVENT } from "../../lib/workspace-deletion";
import { composer, openApp } from "./testing";

/**
 * KOBE-791 (spec delete-workspace §5.4, ac-4): a member of a Workspace pending deletion sees the
 * banner with the date and Export my data, and a read-only Workspace (no composer). A 409
 * `workspace_pending_deletion` makes the chat read the active team again.
 */
let fake: FakeKaiju;
const DELETE_AFTER = "2026-12-29T10:00:00.000Z";

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  fake = new FakeKaiju();
  vi.stubGlobal("fetch", fake.fetch);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const banner = () => screen.findByText(/This workspace will be deleted/);

describe("a Workspace pending deletion", () => {
  it("shows the banner with the date and Export my data, and no composer", async () => {
    fake.teamState = { state: "pending_deletion", deleteAfter: DELETE_AFTER };
    openApp(fake);
    const text = await banner();
    expect(text.querySelector("time")?.getAttribute("datetime")).toBe(DELETE_AFTER);
    const link = within(text).getByRole("link", { name: "Export my data" });
    expect(link.getAttribute("href")).toBe(`/v1/threads/export?team=${fake.teamId}`);
    expect(link.hasAttribute("download")).toBe(true);
    expect(await screen.findByText(/This workspace is read-only until it is deleted/)).toBeTruthy();
    expect(screen.queryByLabelText("Message")).toBeNull();
  });

  it("shows it to a team admin too: the same banner, no deletion actions", async () => {
    fake.teamRole = "team_admin";
    fake.teamState = { state: "pending_deletion", deleteAfter: DELETE_AFTER };
    openApp(fake);
    await banner();
    expect(screen.queryByRole("button", { name: /cancel deletion/i })).toBeNull();
  });

  it("appears when the server says the Workspace turned read-only meanwhile", async () => {
    openApp(fake);
    await composer();
    expect(screen.queryByText(/This workspace will be deleted/)).toBeNull();
    fake.teamState = { state: "pending_deletion", deleteAfter: DELETE_AFTER };
    act(() => {
      window.dispatchEvent(new Event(WORKSPACE_STATE_EVENT));
    });
    await banner();
    await waitFor(() => expect(screen.queryByLabelText("Message")).toBeNull());
  });
});
