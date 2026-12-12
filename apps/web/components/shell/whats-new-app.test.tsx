// @vitest-environment happy-dom
import { cleanup, screen } from "@testing-library/react";
import { RELEASE_NOTES } from "@kaiju/guide/whats-new";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openApp } from "../chat/testing";
import { FakeKaiju } from "../../lib/chat/testing/fake-kaiju";
import { DESKTOP_WIDTH, resizeWindow } from "../../lib/testing/viewport";

/**
 * KOBE-1000 fix: the What's new dialog in the real workspace (ChatApp), as on gate1: an owner
 * whose last seen notes are older than the bundled ones gets the dialog after loading.
 */
let fake: FakeKaiju;

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  fake = new FakeKaiju();
  vi.stubGlobal("fetch", fake.fetch);
  resizeWindow(DESKTOP_WIDTH);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("What's new in the workspace", () => {
  it("opens after load when bundled notes are newer than the last seen", async () => {
    expect(RELEASE_NOTES.length).toBeGreaterThan(0);
    fake.preferences = {
      last_seen_release_member: "2000-01-01-browser-spec",
      last_seen_release_admin: "2000-01-01-browser-spec",
    };
    fake.teamRole = "team_admin";
    openApp(fake);
    expect(
      await screen.findByRole("dialog", { name: /^What's new in / }, { timeout: 10_000 }),
    ).toBeTruthy();
  });
});
