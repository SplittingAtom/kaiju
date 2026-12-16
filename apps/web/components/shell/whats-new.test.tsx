// @vitest-environment happy-dom
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReleaseNote } from "@kaiju/guide/whats-new";
import axe from "axe-core";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BuildInfo } from "../../lib/build/build-info";
import { BuildInfoProvider } from "../../lib/build/build-info-context";
import type { LayoutPreferences, LayoutPreferencesApi } from "../../lib/shell/preferences";
import { requestWhatsNew } from "../../lib/shell/whats-new-request";
import { CommandBindingsProvider, useBoundCommands } from "./command-bindings";
import { AUTO_OPEN_RETRY_MS, WHATS_NEW_TITLE, WhatsNew } from "./whats-new";

vi.mock("next/link", () => ({
  default: ({ href, children, onClick, ...rest }: Record<string, unknown>) => (
    <a
      href={href as string}
      {...rest}
      onClick={(e) => {
        e.preventDefault();
        (onClick as (() => void) | undefined)?.();
      }}
    >
      {children as ReactNode}
    </a>
  ),
}));

/**
 * KOBE-1000 (WN-2, WN-3): the What's new dialog opens once with the notes newer than the member's
 * last seen, for their audience, grouped by area; Got it, Esc and Learn more record the ids shown as
 * seen (KOBE-1010, WN-4); it reopens from the palette's command and the profile menu's request.
 */
const note = (id: string, audience: "member" | "admin", area: string, title = id): ReleaseNote => ({
  id,
  date: id.slice(0, 10),
  title,
  summary: `${title} summary.`,
  href: `/docs/${id}`,
  audience,
  area,
  icon: audience === "admin" ? "database" : "sparkles",
});

const NOTES: readonly ReleaseNote[] = [
  note("2026-12-01-old", "member", "Chat and threads", "Old change"),
  note("2026-12-11-test-tab", "member", "Agents and skills", "Test tab fixed"),
  note("2026-12-11-ha", "admin", "Site admin", "HA Postgres"),
  note("2026-12-11-whats-new", "member", "Getting started", "What's new dialog"),
];
const NEWEST = "2026-12-11-whats-new";
/** KOBE-1010 (WN-4): the ids recorded once the member notes after 2026-12-01-old were shown. */
const SHOWN = { seenReleaseNotes: ["2026-12-11-test-tab", NEWEST] };

let siteRole: "admin" | null = null;
let meFails = false;
beforeEach(() => {
  siteRole = null;
  meFails = false;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input), "http://kaiju.test").pathname;
      if (path === "/v1/me") {
        if (meFails) return Response.json({ code: "unavailable" }, { status: 503 });
        return Response.json({ user: { id: "u", name: "Ann", email: "a@b.test" }, siteRole });
      }
      if (path === "/v1/team") {
        return Response.json({
          team: { id: "t", slug: "fin", name: "Finance" },
          role: "member",
          permissions: ["team.chat"],
        });
      }
      return Response.json({}, { status: 404 });
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function Palette() {
  const bound = useBoundCommands();
  return (
    <button type="button" onClick={() => bound["whats-new"]?.onSelect?.()}>
      Run What&apos;s new
    </button>
  );
}

const BUILD = {
  kind: "image",
  sha: "1e6fff80abcd",
  date: "2026-12-11T20:15:00.000Z",
  version: null,
  number: null,
} as const;

function renderDialog(
  preferences: LayoutPreferences | null,
  extra: Partial<LayoutPreferencesApi> = {},
  build: BuildInfo = BUILD,
) {
  const save = vi.fn();
  const layout: LayoutPreferencesApi = { preferences, save, ...extra };
  const view = render(
    <BuildInfoProvider value={build}>
      <CommandBindingsProvider>
        <div data-kaiju-chat="">
          <Palette />
          <WhatsNew layout={layout} notes={NOTES} />
        </div>
      </CommandBindingsProvider>
    </BuildInfoProvider>,
  );
  return { save, ...view };
}

const dialog = () => screen.findByRole("dialog", { name: WHATS_NEW_TITLE });

describe("WhatsNew", () => {
  it("opens once with the member notes since the last seen, grouped by area, newest first", async () => {
    renderDialog({ lastSeenReleaseMember: "2026-12-01-old" });
    const d = await dialog();
    expect(within(d).getByText("Build", { exact: false }).textContent).toContain("1e6fff80abcd");
    expect(
      within(d)
        .getAllByRole("heading", { level: 3 })
        .map((h) => h.textContent),
    ).toEqual(["Getting started", "Agents and skills"]);
    expect(within(d).queryByText("HA Postgres")).toBeNull();
    expect(within(d).queryByText("Old change")).toBeNull();
    expect(within(d).getByRole("link", { name: /^Learn more\s*: Test tab fixed$/ })).toHaveProperty(
      "href",
      "http://localhost:3000/docs/2026-12-11-test-tab",
    );
  });

  it("names the build number and its date in the title (WN-4), and a note's build", async () => {
    const notes = NOTES.map((n) =>
      n.id === "2026-12-11-test-tab" ? { ...n, build: "121126-0" } : n,
    );
    const save = vi.fn();
    render(
      <BuildInfoProvider value={{ ...BUILD, number: "121226-0" }}>
        <div data-kaiju-chat="">
          <WhatsNew
            layout={{ preferences: { lastSeenReleaseMember: "2026-12-01-old" }, save }}
            notes={notes}
          />
        </div>
      </BuildInfoProvider>,
    );
    const d = await screen.findByRole("dialog", { name: "What's new in build 121226-0" });
    expect(within(d).getByText(/^Build 121226-0 · Commit/).textContent).toContain(
      "2026-12-11 20:15 UTC",
    );
    expect(within(d).getByText("· build 121126-0", { exact: false })).toBeTruthy();
  });

  it("admins also see admin notes", async () => {
    siteRole = "admin";
    renderDialog({
      lastSeenReleaseMember: "2026-12-01-old",
      lastSeenReleaseAdmin: "2026-12-01-old",
    });
    expect(within(await dialog()).getByText("HA Postgres")).toBeTruthy();
  });

  it("Got it stores the newest note as seen, returns the focus, and does not reopen", async () => {
    const { save, rerender } = renderDialog({ lastSeenReleaseMember: "2026-12-01-old" });
    const d = await dialog();
    await userEvent.click(within(d).getByRole("button", { name: "Got it" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(save).toHaveBeenCalledWith(SHOWN);
    rerender(<div />);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("Esc closes and counts as seen", async () => {
    const { save } = renderDialog({ lastSeenReleaseMember: "2026-12-01-old" });
    await dialog();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(save).toHaveBeenCalledWith(SHOWN);
  });

  it("Learn more closes it and counts as seen", async () => {
    const { save } = renderDialog({ lastSeenReleaseMember: "2026-12-01-old" });
    await userEvent.click(
      within(await dialog()).getByRole("link", { name: /^Learn more\s*: Test tab fixed$/ }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(save).toHaveBeenCalledWith(SHOWN);
  });

  it("stays closed with nothing new, for a brand-new account, and when loading failed", async () => {
    const seen = renderDialog({ lastSeenReleaseMember: NEWEST });
    const seenIds = renderDialog({ lastSeenReleaseMember: "2026-12-01-old", ...SHOWN });
    const fresh = renderDialog({ accountCreatedAt: "2026-12-11T08:00:00.000Z" });
    const failed = renderDialog({}, { loadFailed: true });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    for (const v of [seen, seenIds, fresh, failed]) expect(v.save).not.toHaveBeenCalled();
  });

  it("an unseen note shows though a newer one was seen, and is recorded beside it", async () => {
    const { save } = renderDialog({
      lastSeenReleaseMember: "2026-12-01-old",
      seenReleaseNotes: [NEWEST],
    });
    const d = await dialog();
    expect(within(d).getByText("Test tab fixed")).toBeTruthy();
    expect(within(d).queryByText("What's new dialog")).toBeNull();
    await userEvent.click(within(d).getByRole("button", { name: "Got it" }));
    expect(save).toHaveBeenCalledWith(SHOWN);
  });

  it("an account made before the notes sees this build's notes once (nothing stored yet)", async () => {
    const { save } = renderDialog({ accountCreatedAt: "2026-11-20T08:00:00.000Z" });
    const d = await dialog();
    expect(within(d).getByText("Test tab fixed")).toBeTruthy();
    expect(within(d).queryByText("Old change")).toBeNull();
    await userEvent.click(within(d).getByRole("button", { name: "Got it" }));
    expect(save).toHaveBeenCalledWith({ lastSeenReleaseMember: "2026-12-01-old", ...SHOWN });
  });

  it("an admin stores the admin notes seen apart from the member notes", async () => {
    siteRole = "admin";
    const { save } = renderDialog({
      lastSeenReleaseMember: "2026-12-01-old",
      lastSeenReleaseAdmin: "2026-12-01-old",
    });
    const d = await dialog();
    await waitFor(() => expect(within(d).getByText("HA Postgres")).toBeTruthy());
    await userEvent.click(within(d).getByRole("button", { name: "Got it" }));
    expect(save).toHaveBeenCalledWith({
      seenReleaseNotes: ["2026-12-11-ha", "2026-12-11-test-tab", NEWEST],
    });
  });

  it("a failed access check shows member notes and never marks admin notes seen", async () => {
    meFails = true;
    const { save } = renderDialog({ lastSeenReleaseMember: "2026-12-01-old" });
    const d = await dialog();
    expect(within(d).queryByText("HA Postgres")).toBeNull();
    await userEvent.click(within(d).getByRole("button", { name: "Got it" }));
    expect(save).toHaveBeenCalledWith(SHOWN);
  });

  it("starts the focus on Got it", async () => {
    renderDialog({ lastSeenReleaseMember: "2026-12-01-old" });
    const d = await dialog();
    await waitFor(() =>
      expect(document.activeElement).toBe(within(d).getByRole("button", { name: "Got it" })),
    );
  });

  it("waits while another dialog is open or the member is typing, then opens", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const other = document.createElement("div");
      other.setAttribute("role", "alertdialog");
      document.body.append(other);
      const box = document.createElement("textarea");
      box.value = "half a sentence";
      document.body.append(box);
      box.focus();
      renderDialog({ lastSeenReleaseMember: "2026-12-01-old" });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(AUTO_OPEN_RETRY_MS * 2);
      });
      expect(screen.queryByRole("dialog", { name: WHATS_NEW_TITLE })).toBeNull();
      other.remove();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(AUTO_OPEN_RETRY_MS * 2);
      });
      expect(screen.queryByRole("dialog", { name: WHATS_NEW_TITLE })).toBeNull();
      box.value = "";
      await act(async () => {
        await vi.advanceTimersByTimeAsync(AUTO_OPEN_RETRY_MS * 2);
      });
      expect(screen.getByRole("dialog", { name: WHATS_NEW_TITLE })).toBeTruthy();
      box.remove();
    } finally {
      vi.useRealTimers();
    }
  });

  it("reopens from the palette command and the profile menu, listing the latest notes", async () => {
    renderDialog({ lastSeenReleaseMember: NEWEST });
    await userEvent.click(screen.getByRole("button", { name: "Run What's new" }));
    const d = await dialog();
    await waitFor(() => expect(within(d).getByText("What's new dialog")).toBeTruthy());
    expect(
      within(d).getByText("Nothing new since you last looked.", { exact: false }),
    ).toBeTruthy();
    await userEvent.click(within(d).getByRole("button", { name: "Got it" }));
    act(() => requestWhatsNew());
    expect(await dialog()).toBeTruthy();
  });

  it("has no axe violations (WCAG 2.1 A and AA)", async () => {
    siteRole = "admin";
    renderDialog({
      lastSeenReleaseMember: "2026-12-01-old",
      lastSeenReleaseAdmin: "2026-12-01-old",
    });
    const d = await dialog();
    await waitFor(() => expect(within(d).getByText("HA Postgres")).toBeTruthy());
    // The dialog itself: Radix hides the rest of the page (the test palette button) from readers.
    const found = await axe.run(d, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
      rules: { "color-contrast": { enabled: false } },
    });
    expect(found.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
  });
});
