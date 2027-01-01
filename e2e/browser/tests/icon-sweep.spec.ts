import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { SHELL_TIMEOUT_MS } from "./support/constants.js";
import { scanPage, type Finding } from "./support/icon-scan.js";

/**
 * KOBE-898: the icon sweep. Visits every page of the member app, the Team and Site consoles, the
 * Me pages, the docs viewer and the signed-out pages in light and dark at 1440 and 390 px, opens
 * the cheap popups (every `aria-haspopup` control in view, the command palette, the shortcuts
 * sheet, the Threads panel and the Conversation tree), and flags icons that render empty, invisible, squeezed or
 * under 3:1, and pictures and favicons that fail to load (support/icon-scan.ts). It fails on any
 * finding, so it stays a regression check; findings and a screenshot of each are written under
 * `test-results/icon-sweep/` (deployment data: out of git).
 *
 * Read-only: it changes nothing on the deployment except the theme cookie of its own browser.
 * `KAIJU_USER` must be the site Owner (every Site console section) and a team admin of the active
 * team. Not in Gate 5 or any CI job: run it against a deployment by name (README, "Icon sweep").
 *
 *   npx playwright test icon-sweep                      # all four passes
 *   npx playwright test icon-sweep -g "dark at 390"     # one pass
 *   KAIJU_SWEEP_ONLY=/admin/site,/docs npx playwright test icon-sweep   # some routes
 *   KAIJU_SWEEP_SHOTS=1 …   # also a screenshot of every page and popup looked at
 */

// The four passes may run side by side (KAIJU_WORKERS=4): each signs in on its own context.
test.describe.configure({ mode: "parallel" });

const SCHEMES = ["light", "dark"] as const;
type Scheme = (typeof SCHEMES)[number];
const WIDTHS = [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
] as const;
const THEME_COOKIE = "kaiju-theme";
const OUT_DIR = "test-results/icon-sweep";

/** Pages outside the consoles' navigation (apps/web/app/**\/page.tsx). */
const FIXED_ROUTES = [
  "/",
  "/threads",
  "/tree",
  "/agents",
  "/agents?tab=team",
  "/agents?tab=site",
  "/agents/new",
  "/admin",
  "/admin/site",
  "/admin/team",
  "/admin/team/agents/new",
  "/me/approvals",
  "/me/connectors",
  "/me/folders",
  "/me/memory",
  "/me/projects",
  "/me/schedules",
  "/me/settings",
  "/me/shared-cases",
  "/me/sign-in-methods",
  "/me/skills",
  "/me/skills?tab=workbench",
  "/docs",
] as const;

/** Pages a visitor sees before signing in (a fresh context with no session). */
const SIGNED_OUT_ROUTES = ["/sign-in", "/forgot-password", "/reset-password", "/link-sign-in"];

/** Each console's navigation landmark (components/admin/console-nav.tsx). */
const CONSOLE_NAVS = [
  { home: "/admin/site", nav: "Site console sections" },
  { home: "/admin/team", nav: "Team console sections" },
] as const;

/** Detail pages: the first link on `list` whose path matches `link` (when the list has one). */
const DETAILS = [
  { list: "/agents?tab=team", link: /^\/admin\/team\/agents\/(?!new$)[^/]+$/ },
  { list: "/agents", link: /^\/agents\/(?!new$)[^/]+$/ },
  { list: "/admin/team/skills", link: /^\/admin\/team\/skills\/(?!new$)[^/]+$/ },
  { list: "/me/skills?tab=workbench", link: /^\/me\/skills\/drafts\/[^/]+$/ },
  { list: "/me/skills", link: /^\/me\/skills\/catalog\/[^/]+$/ },
  { list: "/me/projects", link: /^\/me\/projects\/[^/]+$/ },
  { list: "/me/folders", link: /^\/me\/folders\/[^/]+$/ },
  { list: "/admin/site/skill-review", link: /^\/admin\/site\/skill-review\/[^/]+$/ },
  { list: "/admin/site/skill-tags", link: /^\/admin\/site\/skill-tags\/catalog\/[^/]+$/ },
] as const;

/** Popup openers never clicked, even though they only open a confirmation. */
const RISKY = /delete|remove|revoke|reset|disable|archive|trash|sign out|log out|restore|purge/i;
/** At most this many popups opened per page (the ones in view first). */
const MAX_POPUPS = 14;
/** At most this many hover/focus re-checks per page. */
const MAX_HOVERS = 20;

interface Located extends Finding {
  readonly route: string;
  readonly scheme: Scheme;
  readonly width: number;
  /** What was open: the page, or the popup opened from a control. */
  readonly state: string;
  screenshot?: string;
}

const slug = (s: string) =>
  s
    .replace(/^\//, "")
    .replace(/[^a-z0-9]+/gi, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60) || "root";

/** Waits until the page has checked access and loaded its data. */
async function settle(page: Page, scheme: Scheme): Promise<void> {
  await expect(page.locator("html")).toHaveAttribute("data-theme", scheme, {
    timeout: SHELL_TIMEOUT_MS,
  });
  await expect(page.getByRole("status").filter({ hasText: /^(Checking your access|Loading)/ }))
    .toHaveCount(0, { timeout: SHELL_TIMEOUT_MS })
    .catch(() => undefined);
  await page.waitForLoadState("networkidle", { timeout: 8_000 }).catch(() => undefined);
  // Transitions (menus fading in, the rail sliding) end before anything is measured.
  await page.waitForTimeout(400);
}

/** The section links of both consoles, the docs pages and the detail pages, found at 1440 px. */
async function collectRoutes(page: Page, scheme: Scheme): Promise<string[]> {
  const only = process.env["KAIJU_SWEEP_ONLY"];
  if (only) return only.split(",").map((s) => s.trim());
  const routes: string[] = [...FIXED_ROUTES];
  const panel = page.locator("[data-kaiju-panel]");
  const hrefsOf = (links: Locator) =>
    links.evaluateAll((as) => as.map((a) => (a.getAttribute("href") ?? "").split("#")[0] ?? ""));
  for (const { home, nav } of CONSOLE_NAVS) {
    await page.goto(home);
    await settle(page, scheme);
    routes.push(...(await hrefsOf(panel.getByRole("navigation", { name: nav }).getByRole("link"))));
  }
  await page.goto("/docs");
  await settle(page, scheme);
  routes.push(
    ...(await hrefsOf(panel.getByRole("navigation", { name: "Guide" }).getByRole("link"))),
  );
  for (const { list, link } of DETAILS) {
    await page.goto(list);
    await settle(page, scheme);
    const hrefs = await hrefsOf(panel.locator("main a[href]"));
    const path = hrefs.map((h) => h.split("?")[0] ?? "").find((h) => link.test(h));
    if (path) routes.push(path);
  }
  // A conversation with answers, for the message actions (the newest thread of the member).
  const thread = await page.evaluate(async () => {
    const res = await fetch("/v1/threads");
    if (!res.ok) return null;
    const body = (await res.json()) as { threads?: { thread_id?: string; id?: string }[] };
    const first = body.threads?.[0];
    return first?.thread_id ?? first?.id ?? null;
  });
  if (thread) routes.push(`/?thread=${thread}`);
  return [...new Set(routes.filter((r) => r.startsWith("/")))];
}

/**
 * Waits until no transition or finite animation is running (a row's actions fading in on hover,
 * a drawer sliding), so nothing is measured half-way; spinners (infinite) are ignored.
 */
async function quiet(page: Page): Promise<void> {
  // A transition starts on the next frame after the hover or focus that triggers it.
  await page.waitForTimeout(60);
  await page
    .waitForFunction(
      () =>
        document
          .getAnimations()
          .every((a) => a.playState !== "running" || a.effect?.getTiming().iterations === Infinity),
      undefined,
      { timeout: 2_000, polling: 50 },
    )
    .catch(() => undefined);
}

/** Opens each popup control in scope, scans what opened, and closes it again. */
async function scanPopups(page: Page, record: (state: string) => Promise<void>): Promise<void> {
  const openers = await page.evaluate(
    ({ risky, max }) => {
      const scope =
        document.querySelector("[data-kaiju-panel]") ??
        document.querySelector("[role=dialog]") ??
        document.body;
      const out: string[] = [];
      // One of each kind: the ⋯ menus of a list's rows are the same menu ("Actions for …").
      const kinds = new Set<string>();
      let n = Number(document.documentElement.dataset["iconSweepSeq"] ?? "0");
      for (const el of scope.querySelectorAll(
        "[aria-haspopup]:not([aria-haspopup='false']):not(:disabled)",
      )) {
        if (el.closest("[inert], [aria-hidden='true']")) continue;
        const r = el.getBoundingClientRect();
        if (r.width < 1 || r.height < 1 || r.bottom < 0 || r.top > window.innerHeight) continue;
        const name = `${el.getAttribute("aria-label") ?? ""} ${el.textContent ?? ""}`;
        if (new RegExp(risky, "i").test(name)) continue;
        const kind = (el.getAttribute("aria-label") ?? el.textContent ?? "").replace(/ for .*/, "");
        if (kinds.has(kind)) continue;
        kinds.add(kind);
        let id = el.getAttribute("data-icon-sweep");
        if (!id) {
          n += 1;
          id = String(n);
          el.setAttribute("data-icon-sweep", id);
        }
        out.push(id);
        if (out.length >= max) break;
      }
      document.documentElement.dataset["iconSweepSeq"] = String(n);
      return out;
    },
    { risky: RISKY.source, max: MAX_POPUPS },
  );
  const url = page.url();
  for (const id of openers) {
    const opener = page.locator(`[data-icon-sweep="${id}"]`);
    const name = ((await opener.getAttribute("aria-label").catch(() => null)) ?? id).slice(0, 40);
    try {
      await opener.click({ timeout: 3_000 });
      await page.waitForTimeout(350);
      await record(`popup "${name}"`);
    } catch {
      // A control that moved or closed with the previous popup: nothing to scan.
    }
    await page.keyboard.press("Escape");
    await page.waitForTimeout(150);
    if (page.url() !== url) await page.goto(url).catch(() => undefined);
  }
}

/** The chat's own surfaces: the command palette, the shortcuts sheet, the phone drawer. */
async function scanChatExtras(page: Page, record: (state: string) => Promise<void>) {
  const tryState = async (state: string, open: () => Promise<void>) => {
    try {
      await open();
      await page.waitForTimeout(400);
      await record(state);
    } catch {
      // Not offered here (the drawer only on a phone, the palette only on a wide screen).
    }
    await page.keyboard.press("Escape");
    await page.waitForTimeout(150);
  };
  await tryState("command palette", async () => {
    await page.locator("body").press("ControlOrMeta+k");
    await expect(page.getByRole("dialog", { name: "Command palette" })).toBeVisible({
      timeout: 3_000,
    });
  });
  await tryState("shortcuts sheet", async () => {
    await page.locator("body").click({ position: { x: 2, y: 2 } });
    await page.keyboard.press("?");
    await expect(page.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeVisible({
      timeout: 3_000,
    });
  });
  await tryState("workspace drawer", async () => {
    const open = page.getByRole("button", { name: "Show the Workspace Rail" });
    if (!(await open.isVisible())) throw new Error("no drawer");
    await open.click();
  });
  // The last answer's actions show on hover.
  const answer = page.locator('[data-role="assistant"]').last();
  if (await answer.isVisible().catch(() => false)) {
    await answer.hover().catch(() => undefined);
    await page.waitForTimeout(250);
    await record("answer hovered");
  }
  // The Conversation tree of the open thread (its rows' ⋯ actions: KOBE-897), and its popups.
  const treeButton = page
    .locator("header")
    .filter({ has: page.locator("#kaiju-thread-title") })
    .getByRole("button", { name: /^Conversation tree/ });
  if (await treeButton.isVisible().catch(() => false)) {
    try {
      await treeButton.click();
      await expect(page.locator('[data-kaiju-panel="conversation-tree"]')).toBeVisible({
        timeout: 10_000,
      });
      await page.waitForTimeout(600);
      await record("conversation tree");
      const row = page.locator('[data-kaiju-panel="conversation-tree"] [role="treeitem"]').first();
      if (await row.isVisible().catch(() => false)) {
        await row.hover();
        await record("conversation tree row hovered");
      }
      await scanPopups(page, (state) => record(`conversation tree ${state}`));
    } catch {
      // No tree for this thread.
    }
    await page.keyboard.press("Escape");
  }
}

/** Each favicon and touch icon the page links answers with an image. */
async function faviconFindings(page: Page): Promise<Finding[]> {
  const hrefs = await page
    .locator("link[rel~='icon'], link[rel='apple-touch-icon']")
    .evaluateAll((ls) => ls.map((l) => (l as HTMLLinkElement).href));
  const out: Finding[] = [];
  for (const href of [...new Set(hrefs)]) {
    const res = await page.request.get(href).catch(() => null);
    const type = res?.headers()["content-type"] ?? "";
    const size = res ? (await res.body()).length : 0;
    if (!res?.ok() || !type.startsWith("image/") || size === 0) {
      out.push({
        kind: "favicon-broken",
        label: href,
        where: "head > link[rel=icon]",
        detail: `${res?.status() ?? "no answer"} ${type} ${size} bytes`,
        id: "",
        box: { x: 0, y: 0, width: 0, height: 0 },
      });
    }
  }
  return out;
}

/** Screenshot around the element, padded, so the reader sees it in its row. */
async function shoot(page: Page, f: Located, file: string): Promise<string | undefined> {
  try {
    if (f.id) {
      await page
        .locator(`[data-icon-sweep="${f.id}"]`)
        .scrollIntoViewIfNeeded({ timeout: 2_000 })
        .catch(() => undefined);
    }
    const box = f.id
      ? await page.locator(`[data-icon-sweep="${f.id}"]`).boundingBox({ timeout: 2_000 })
      : null;
    const vp = page.viewportSize() ?? { width: 1440, height: 900 };
    const pad = 48;
    const clip = box
      ? {
          x: Math.max(0, box.x - pad),
          y: Math.max(0, box.y - pad),
          width: Math.min(vp.width, Math.max(box.width, 1) + pad * 2),
          height: Math.min(vp.height, Math.max(box.height, 1) + pad * 2),
        }
      : undefined;
    await page.screenshot({ path: file, ...(clip ? { clip } : {}) });
    return file;
  } catch {
    return undefined;
  }
}

/** Findings that are not defects, each with its reason (keep this list short). */
const ACCEPTED: readonly { readonly kind: string; readonly label: RegExp; readonly why: string }[] =
  [];

/**
 * The checks themselves: a page with one planted defect of each kind must report each of them,
 * so a sweep with no findings means no defects, not checks that stopped working.
 */
test("the sweep's checks catch planted defects", async ({ page }) => {
  await page.goto("/sign-in");
  await page.evaluate(() => {
    const glyph =
      '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"><circle cx="12" cy="12" r="8"/></svg>';
    const host = document.createElement("div");
    host.style.cssText =
      "position:fixed;inset:0;z-index:99999;background:#fff;display:flex;gap:16px;padding:24px";
    host.innerHTML = [
      `<button aria-label="squeezed" style="display:flex;width:24px;height:24px;padding:0 12px">${glyph.replace("<svg", '<svg style="flex-shrink:1;min-width:0"')}</button>`,
      `<button aria-label="faint" style="width:32px;height:32px;color:#eee;background:#fff">${glyph}</button>`,
      `<button aria-label="empty" style="width:32px;height:32px"><svg width="16" height="16" viewBox="0 0 24 24"></svg></button>`,
      `<button aria-label="ghost" style="width:32px;height:32px;opacity:0">${glyph}</button>`,
      '<img alt="broken" src="/kobe-898-no-such-picture.png" width="32" height="32">',
      `<button aria-label="fine" style="width:32px;height:32px;color:#000">${glyph}</button>`,
    ].join("");
    document.body.append(host);
  });
  await expect
    .poll(() => page.locator('img[alt="broken"]').evaluate((i) => (i as HTMLImageElement).complete))
    .toBe(true);
  const scan = await scanPage(page);
  const kinds = Object.fromEntries(scan.findings.map((f) => [f.label, f.kind]));
  expect(kinds).toMatchObject({
    squeezed: "icon-zero-size",
    faint: "icon-contrast",
    empty: "icon-empty-glyph",
    broken: "img-broken",
  });
  expect(kinds["fine"]).toBeUndefined();
  expect(scan.hidden).toHaveLength(1);
  const ghost = scan.hidden[0] ?? "";
  await page.locator(`[data-icon-sweep="${ghost}"]`).hover();
  expect((await scanPage(page, { only: ghost })).findings.map((f) => f.kind)).toEqual([
    "icon-invisible",
  ]);
});

for (const scheme of SCHEMES) {
  for (const size of WIDTHS) {
    test(`icons and pictures render in ${scheme} at ${size.width}`, async ({
      browser,
      page,
      context,
      baseURL,
    }) => {
      test.setTimeout(45 * 60_000);
      if (!baseURL) throw new Error("KAIJU_BASE_URL is required");
      await context.addCookies([{ name: THEME_COOKIE, value: scheme, url: baseURL }]);
      await page.emulateMedia({ colorScheme: scheme });
      await page.setViewportSize(WIDTHS[0]);
      const routes = await collectRoutes(page, scheme);
      await page.setViewportSize(size);

      const pass = `${scheme}-${size.width}`;
      const shots = join(OUT_DIR, "shots", pass);
      mkdirSync(shots, { recursive: true });
      const found: Located[] = [];
      const seen = new Set<string>();
      const failures: string[] = [];
      const coverage: string[] = [];
      const untinted = new Map<string, Located>();

      const sweep = async (view: Page, list: readonly string[]) => {
        for (const route of list) {
          const record = async (state: string) => {
            await quiet(view);
            const scan = await scanPage(view);
            for (const u of scan.untinted) {
              const key = `${u.label}|${u.where}`;
              if (!untinted.has(key)) {
                untinted.set(key, { ...u, route, scheme, width: size.width, state });
              }
            }
            if (process.env["KAIJU_SWEEP_SHOTS"] === "1") {
              await view
                .screenshot({ path: join(shots, "states", `${slug(route)}-${slug(state)}.png`) })
                .catch(() => undefined);
            }
            coverage.push(
              `${route} [${state}] ${scan.checked} icon controls, ${scan.hidden.length} hidden`,
            );
            const extra: Finding[] = [];
            for (const id of scan.hidden.slice(0, MAX_HOVERS)) {
              const control = view.locator(`[data-icon-sweep="${id}"]`);
              await control.hover({ timeout: 1_500 }).catch(() => undefined);
              await quiet(view);
              const hovered = await scanPage(view, { only: id });
              if (hovered.findings.length === 0) continue;
              await control.focus({ timeout: 1_500 }).catch(() => undefined);
              await quiet(view);
              const focused = await scanPage(view, { only: id });
              extra.push(...focused.findings);
            }
            await view.mouse.move(0, 0);
            for (const f of [...scan.findings, ...extra]) {
              if (ACCEPTED.some((a) => a.kind === f.kind && a.label.test(f.label))) continue;
              const key = `${f.kind}|${f.label}|${f.where}|${state.startsWith("popup") ? state : ""}`;
              if (seen.has(key)) continue;
              seen.add(key);
              const located: Located = { ...f, route, scheme, width: size.width, state };
              located.screenshot = await shoot(
                view,
                located,
                join(shots, `${String(found.length + 1).padStart(3, "0")}-${slug(route)}.png`),
              );
              found.push(located);
            }
          };
          await test.step(`${pass} ${route}`, async () => {
            try {
              await view.goto(route);
              await settle(view, scheme);
              await record("view");
              await scanPopups(view, record);
              if (route === "/" || route.startsWith("/?thread="))
                await scanChatExtras(view, record);
            } catch (error) {
              failures.push(
                `${route}: ${error instanceof Error ? error.message.split("\n")[0] : error}`,
              );
            }
          });
        }
      };
      await sweep(page, routes);
      // The signed-out pages, in a context with no session.
      const signedOut = await browser.newContext({
        storageState: { cookies: [], origins: [] },
        colorScheme: scheme,
        viewport: size,
      });
      try {
        await signedOut.addCookies([{ name: THEME_COOKIE, value: scheme, url: baseURL }]);
        await sweep(await signedOut.newPage(), SIGNED_OUT_ROUTES);
      } finally {
        await signedOut.close();
      }
      await page.goto("/");
      for (const f of await faviconFindings(page)) {
        found.push({ ...f, route: "/", scheme, width: size.width, state: "head" });
      }

      writeFileSync(join(OUT_DIR, `findings-${pass}.json`), JSON.stringify(found, null, 2));
      writeFileSync(join(OUT_DIR, `coverage-${pass}.txt`), coverage.join("\n"));
      // Not a failure (icon-scan.ts `untinted`): the list to review for KOBE-912's long tail.
      writeFileSync(
        join(OUT_DIR, `untinted-${pass}.txt`),
        [...untinted.values()]
          .map((u) => `${u.route} [${u.state}] "${u.label}" ${u.detail} (${u.where})`)
          .join("\n"),
      );
      const lines = found.map(
        (f) =>
          `${f.kind} ${f.route} [${f.state}] "${f.label}" ${f.detail} (${f.where})${f.screenshot ? ` → ${f.screenshot}` : ""}`,
      );
      console.log(
        `${pass}: ${routes.length} routes, ${found.length} findings\n${lines.join("\n")}`,
      );
      expect(failures, "routes that could not be swept").toEqual([]);
      expect(lines, "icons or pictures that render empty, invisible or broken").toEqual([]);
    });
  }
}
