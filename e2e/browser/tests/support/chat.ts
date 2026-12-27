import { expect, test as base, type Locator, type Page } from "@playwright/test";
import {
  ALL_NOTES_SEEN,
  RUN_START_TIMEOUT_MS,
  RUN_TIMEOUT_MS,
  SHELL_TIMEOUT_MS,
  WAITING_FOR_AGENT,
} from "./constants.js";

/**
 * The Workspace Rail's sections (KOBE-1129): the accordion holding Projects, My Files, Memory and
 * the app sections, so a spec finds a project row or a file row in it whichever section has it.
 */
export function filesSection(page: Page): Locator {
  return page.locator("#kaiju-rail-sections");
}

/** A section's header button in the Workspace Rail ("Projects", "My Files", an app's title). */
export function sectionHeader(page: Page, name: string): Locator {
  return page.locator("[data-kaiju-section-header]").getByRole("button", {
    name: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`),
  });
}

/** A section's panel (the region its header names), by the section id (`projects`, `app:<id>`). */
export function sectionPanel(page: Page, id: string): Locator {
  return page.locator(`[data-kaiju-section="${id}"] > [role="region"]`);
}

/** The chat's address parameter for the open thread (`/?thread=<id>`). */
const THREAD_PARAM = "thread";
/** The Workspace Rail's element id (apps/web rail-resize.tsx). */
const RAIL_ID = "kaiju-workspace-rail";
/** The active team, recorded by the chat in local storage; the API wants it as a header. */
const TEAM_KEY = "kaiju.lastTeamId";
const TEAM_HEADER = "x-kaiju-team";
/** How long clean-up waits for a busy thread (its run or title call) to settle before Trash. */
const TRASH_SETTLE_MS = 60_000;
const TRASH_RETRY_MS = 2_000;

/**
 * One conversation in the chat, driven through roles, labels and `data-kaiju-*` attributes. Every
 * thread it sees is moved to Trash when the test ends (`chat` fixture), so a run leaves the
 * deployment's thread list as it was.
 */
export class Chat {
  private readonly seen: string[] = [];

  constructor(readonly page: Page) {}

  get composer(): Locator {
    return this.page.getByRole("textbox", { name: "Message", exact: true });
  }

  get steering(): Locator {
    return this.page.locator("[data-kaiju-steering]");
  }

  get list(): Locator {
    return this.page.locator('[data-kaiju-scroll="messages"]');
  }

  get userMessages(): Locator {
    return this.page.locator('[data-role="user"]');
  }

  get answers(): Locator {
    return this.page.locator('[data-role="assistant"]');
  }

  /** A new conversation: the chat's root opens an empty draft, Projects and My Files open. */
  async open(): Promise<void> {
    await this.page.goto("/");
    await expect(this.composer).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
    // Every spec starts with both columns open (KOBE-913): a collapse saved by this member earlier,
    // by hand or by another spec, would fold the conversation (and hide the composer) as soon as
    // an artifact opens.
    // KOBE-1000: and with the What's new dialog seen (a modal over the chat after every deploy).
    await this.clearCollapsedColumns();
    // Every spec starts with Projects and My Files open, whatever this member last chose (KOBE-1129).
    await this.showBothPanels("files");
  }

  /**
   * Forgets the member's saved column collapse (`collapsed_columns`), marks every release note seen
   * (`last_seen_release_member` and `_admin`, KOBE-1000), and reloads if either changed.
   */
  private async clearCollapsedColumns(): Promise<void> {
    const had = await this.page.evaluate(async (seenAll) => {
      const res = await fetch("/v1/me/preferences");
      const prefs = ((await res.json()) as { preferences: Record<string, unknown> }).preferences;
      const saved = prefs["collapsed_columns"];
      const any =
        typeof saved === "object" &&
        saved !== null &&
        Object.values(saved).some(
          (band) =>
            typeof band === "object" &&
            band !== null &&
            Object.values(band).some((v) => v === true),
        );
      const unseen =
        prefs["last_seen_release_member"] !== seenAll ||
        prefs["last_seen_release_admin"] !== seenAll;
      if (!any && !unseen) return false;
      const put = await fetch("/v1/me/preferences", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          ...(any ? { collapsed_columns: {} } : {}),
          ...(unseen
            ? { last_seen_release_member: seenAll, last_seen_release_admin: seenAll }
            : {}),
        }),
      });
      if (!put.ok) throw new Error(`clearing the layout preferences failed: ${put.status}`);
      return true;
    }, ALL_NOTES_SEEN);
    if (had) {
      await this.page.reload();
      await expect(this.composer).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
    }
  }

  /** The Workspace Rail's top line (WR-6): Workspace, New, Threads, Team console, collapse. */
  get railHeader(): Locator {
    return this.page.locator("[data-rail-header]");
  }

  /**
   * Opens the Workspace Rail's Projects and My Files sections, and with `apps` the first app
   * section too (the layout is saved per member per Workspace, so another spec or device may have
   * closed them). Nothing to do where the rail is not on screen (a phone); below 1100 px it is set
   * up in the drawer, which is closed again.
   */
  async showBothPanels(tab: "files" | "apps" = "files"): Promise<void> {
    // The member's stored layout arrives after the first paint and would close sections again
    // under this set-up: wait until the rail applied it (KOBE-415, KOBE-1129).
    const rail = this.page.locator(`#${RAIL_ID}`);
    if ((await rail.count()) > 0) {
      await expect(rail).toHaveAttribute("data-settled", "", { timeout: SHELL_TIMEOUT_MS });
    }
    const projects = sectionHeader(this.page, "Projects");
    // A collapsed rail: its strip's My Files icon expands it (below 1100 px, as a drawer).
    const strip = this.page.getByRole("button", { name: "Show My Files" });
    let opened = false;
    if (!(await projects.isVisible()) && (await strip.isVisible())) {
      await strip.click();
      opened = true;
    }
    if (!(await projects.isVisible())) return;
    await this.openSection("Projects");
    await this.openSection("My Files");
    // App sections: the first open with `apps`; otherwise closed, so no app runs under a spec.
    const apps = this.page.locator('[data-kaiju-section^="app:"] [aria-expanded]');
    for (const [i, app] of (await apps.all()).entries()) {
      const want = tab === "apps" && i === 0;
      if (((await app.getAttribute("aria-expanded")) === "true") !== want) await app.click();
    }
    const drawer = this.page.locator(`#${RAIL_ID}[data-drawer]`);
    if (opened && (await drawer.isVisible())) {
      await this.page.keyboard.press("Escape");
      await expect(drawer).toHaveCount(0);
    }
  }

  /** Opens one Workspace Rail section by its header's name, if it is closed. */
  async openSection(name: string): Promise<Locator> {
    const header = sectionHeader(this.page, name).first();
    await expect(header).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
    if ((await header.getAttribute("aria-expanded")) !== "true") await header.click();
    await expect(header).toHaveAttribute("aria-expanded", "true");
    return header;
  }

  /** The Threads panel over the workspace (KOBE-453). */
  get threadsPanel(): Locator {
    return this.page.getByRole("dialog", { name: "Threads" });
  }

  /**
   * Opens the Threads panel the way a member does: Threads on the rail's top line, the collapsed
   * rail's Show threads, or on a phone the drawer's Threads. Returns the panel.
   */
  async openThreads(): Promise<Locator> {
    const panel = this.threadsPanel;
    // After a load or a reload the workspace first (at /threads the panel opens with it).
    await this.railHeader.first().waitFor({ state: "attached", timeout: SHELL_TIMEOUT_MS });
    if (await panel.isVisible()) return panel;
    // The name carries the activity while a conversation runs ("Threads panel, …").
    const line = this.railHeader.getByRole("button", { name: /^Threads panel/ });
    const strip = this.page.getByRole("button", { name: /^Show threads/ });
    if (await line.first().isVisible()) await line.first().click();
    else if (await strip.isVisible()) await strip.click();
    else {
      await this.page.getByRole("button", { name: "Show the Workspace Rail" }).click();
      await this.page
        .getByRole("dialog", { name: "Workspace Rail" })
        .getByRole("button", { name: /^Threads panel/ })
        .click();
    }
    await expect(panel).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
    return panel;
  }

  /** Closes the Threads panel if it is open (its Close button). */
  async closeThreads(): Promise<void> {
    const panel = this.threadsPanel;
    if (!(await panel.isVisible())) return;
    await panel.getByRole("button", { name: "Close Threads" }).click();
    await expect(panel).toBeHidden();
  }

  async send(text: string): Promise<void> {
    await this.composer.fill(text);
    await this.composer.press("Enter");
  }

  /**
   * Queues a message behind the run and waits until it went: the composer empties once the
   * server took it. An Enter while the previous message is still being sent is not taken
   * (one message at a time), so back-to-back queued sends wait on this (KOBE-415).
   */
  async queue(text: string): Promise<void> {
    await this.send(text);
    await expect(this.composer).toHaveValue("");
  }

  /** Sends a message and waits for its answer to finish; returns the thread's id. */
  async ask(text: string): Promise<string> {
    const before = await this.answers.count();
    await this.send(text);
    const id = await this.threadId();
    await expect
      .poll(() => this.answers.count(), { timeout: RUN_TIMEOUT_MS, intervals: [1_000] })
      .toBeGreaterThan(before);
    await this.waitForIdle();
    return id;
  }

  /** The open thread's id from the address, remembered for clean-up. */
  async threadId(): Promise<string> {
    let id: string | null = null;
    await expect
      .poll(
        () => {
          id = new URL(this.page.url()).searchParams.get(THREAD_PARAM);
          return id;
        },
        { timeout: RUN_START_TIMEOUT_MS },
      )
      .toBeTruthy();
    const found = id as unknown as string;
    if (!this.seen.includes(found)) this.seen.push(found);
    return found;
  }

  /** Waits until the panel is non-idle (a run or queue holds the thread), if that shows at all. */
  async waitForBusy(timeout = RUN_START_TIMEOUT_MS): Promise<void> {
    await expect(this.steering).not.toHaveAttribute("data-state", "idle", { timeout });
  }

  /**
   * Waits until nothing runs: the steering panel idle, no answer streaming and no message waiting
   * for the agent. Checked twice a moment apart, so a queued message starting in between counts.
   */
  async waitForIdle(timeout = RUN_TIMEOUT_MS): Promise<void> {
    for (let pass = 0; pass < 2; pass += 1) {
      await expect(this.steering).toHaveAttribute("data-state", "idle", { timeout });
      await expect(this.page.locator('[data-role="assistant"][aria-busy="true"]')).toHaveCount(0, {
        timeout,
      });
      await expect(this.page.getByText(WAITING_FOR_AGENT)).toHaveCount(0, { timeout });
      await this.page.waitForTimeout(1_500);
    }
  }

  /** Hover reveals a message's actions; `name` is the action's accessible name. */
  async messageAction(message: Locator, name: string): Promise<Locator> {
    await message.hover();
    const action = message.getByRole("button", { name, exact: true });
    await expect(action).toBeVisible();
    return action;
  }

  /**
   * The composer's toolbar: Attach, the Agent, Model and Thinking selectors (until the first
   * prompt, KOBE-418/450), Send.
   */
  get toolbar(): Locator {
    return this.page.locator("[data-composer-toolbar]");
  }

  /** The latest answer's Compact now icon, beside its thumbs down (KOBE-418). */
  get compactNow(): Locator {
    return this.answers.last().getByRole("button", { name: "Compact now", exact: true });
  }

  /** The line below the composer: after the first prompt, the selectors, then the gauge (KOBE-450). */
  get footer(): Locator {
    return this.page.locator("[data-composer-footer]");
  }

  /**
   * The composer's Model and Thinking selectors. After the first prompt they sit on the line
   * below the composer (KOBE-450); before it in the toolbar, or in its folded "Agent and model"
   * menu on a narrow composer (opened here when it is closed).
   */
  async selectors(): Promise<Locator> {
    const below = this.page.locator('[data-composer-selectors="below"]');
    if ((await below.count()) > 0) return below;
    const folded = this.toolbar.getByRole("button", { name: "Agent and model", exact: true });
    if (await folded.isVisible()) {
      if ((await folded.getAttribute("aria-expanded")) !== "true") await folded.click();
      return this.page.getByRole("group", { name: "Agent and model", exact: true });
    }
    return this.toolbar;
  }

  /**
   * Moves every thread this test opened to Trash with the chat's own API call, made from the page
   * so the browser sends the session cookie and the Origin the server's CSRF check wants. A thread
   * whose run (or its title call after the run) has not settled answers 409 `thread_busy`: that
   * one is asked again a moment later, for up to `TRASH_SETTLE_MS`, so no thread is left behind
   * for the next run's specs to find.
   */
  async trashAll(): Promise<void> {
    if (this.seen.length === 0) return;
    // Taken off the list: a spec that cleans up in `finally` and the fixture don't trash twice.
    const ids = this.seen.splice(0);
    const failures = await this.page
      .evaluate(
        async ({ ids, teamKey, teamHeader, settleMs, retryMs }) => {
          const team = window.localStorage.getItem(teamKey);
          const headers: Record<string, string> = team ? { [teamHeader]: team } : {};
          const failed: string[] = [];
          const trash = async (id: string): Promise<string | null> => {
            const deadline = Date.now() + settleMs;
            for (;;) {
              const res = await fetch(`/v1/threads/${encodeURIComponent(id)}`, {
                method: "DELETE",
                headers,
              }).catch(() => null);
              if (res?.ok) return null;
              const code = res
                ? ((await res.json().catch(() => null)) as { code?: string } | null)?.code
                : undefined;
              if (code !== "thread_busy" || Date.now() > deadline) {
                return `${res?.status ?? "network error"}${code ? ` ${code}` : ""}`;
              }
              await new Promise((r) => setTimeout(r, retryMs));
            }
          };
          for (const id of ids) {
            const failure = await trash(id);
            if (failure !== null) failed.push(`${id}: ${failure}`);
          }
          return failed;
        },
        {
          ids,
          teamKey: TEAM_KEY,
          teamHeader: TEAM_HEADER,
          settleMs: TRASH_SETTLE_MS,
          retryMs: TRASH_RETRY_MS,
        },
      )
      .catch((e: unknown) => [`all: ${String(e)}`]);
    for (const failure of failures) console.warn(`could not move thread to Trash (${failure})`);
  }
}

/** `test` with a `chat` fixture that cleans up the threads it opened. */
export const test = base.extend<{ chat: Chat }>({
  chat: async ({ page }, use) => {
    const chat = new Chat(page);
    await use(chat);
    await chat.trashAll();
  },
});

export { expect };
