import { test, type APIRequestContext, type Browser, type Page } from "@playwright/test";
import { STORAGE_STATE } from "../tests/support/constants.js";
import { Chat } from "../tests/support/chat.js";
import {
  kindOfFailureText,
  kindOfRejection,
  routeOf,
  summaryLines,
  type FailureRecord,
} from "./record.ts";

/**
 * The reachability benchmark (KOBE-1155): several signed-in sessions converse with the agent at
 * once, keep their event streams and side panels open, idle in between, and an API loop polls
 * beside them. Every failed request is counted by kind (status 0 / network, aborted, 5xx) with
 * its time and route, and every "Kaiju is unreachable" the page shows, with where it showed.
 *
 *   npx playwright test -c playwright.reach.config.ts -g steady    # 22 min, short gaps
 *   npx playwright test -c playwright.reach.config.ts -g restart   # 14 min; restart the
 *       server and web Deployments a few minutes in (from outside: the harness never does)
 *   npx playwright test -c playwright.reach.config.ts -g idle      # 18 min, gaps of 200-260 s,
 *       longer than the proxy's and Node's keep-alive timeouts
 *
 * Knobs: KAIJU_REACH_MINUTES, KAIJU_REACH_SESSIONS (default 3). Output: `REACH {json}` per
 * failure and a `REACH-SUMMARY` block per condition on stdout. Each session's threads go to Trash.
 */

const UNREACHABLE = "Kaiju is unreachable";
/** A short, cheap turn. */
const SHORT_PROMPT = "No tools. Reply with the single word ALPHA.";
/** A turn like a data analysis: a tool run with a large output and a chart file. */
const HEAVY_PROMPT =
  "Use Python (pandas, matplotlib): build a DataFrame of 6000 rows with columns a, b, c of " +
  "random numbers (seed 1), print df.to_string() in full, save a line chart of column a to " +
  "reach-chart.png, then reply with the single word DONE.";
const TEAM_KEY = "kaiju.lastTeamId";

interface Condition {
  readonly name: "steady" | "restart" | "idle";
  readonly minutes: number;
  /** Gap between turns, ms: [min, max]. */
  readonly gap: readonly [number, number];
  /** The API loop's period while the session is not idling, ms (0: only after each turn). */
  readonly apiEveryMs: number;
}

const CONDITIONS: readonly Condition[] = [
  { name: "steady", minutes: 22, gap: [30_000, 90_000], apiEveryMs: 5_000 },
  { name: "restart", minutes: 14, gap: [20_000, 60_000], apiEveryMs: 3_000 },
  { name: "idle", minutes: 18, gap: [200_000, 260_000], apiEveryMs: 0 },
];

/** Installed before every page script: records rejected fetches and shown "unreachable" text. */
function pageProbe(phrase: string): void {
  type Rec = Record<string, unknown>;
  const w = window as unknown as { __reach: Rec[] };
  w.__reach = [];
  const orig = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const method = init?.method ?? (input instanceof Request ? input.method : "GET");
    const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
    const started = Date.now();
    try {
      return await orig(input, init);
    } catch (err) {
      const e = err as { name?: string; message?: string };
      w.__reach.push({
        type: "fetch",
        t: Date.now(),
        url,
        method,
        name: e?.name ?? "?",
        message: String(e?.message ?? "").slice(0, 160),
        aborted: Boolean(signal?.aborted),
        ms: Date.now() - started,
        online: navigator.onLine,
        visible: document.visibilityState,
      });
      throw err;
    }
  };
  const seen = new WeakSet<Node>();
  const describe = (el: Element | null): string => {
    const parts: string[] = [];
    for (let n = el, i = 0; n && i < 6; n = n.parentElement, i += 1) {
      const id = n.id ? `#${n.id}` : "";
      const role = n.getAttribute("role") ? `[role=${n.getAttribute("role")}]` : "";
      const label = n.getAttribute("aria-label") ? `[${n.getAttribute("aria-label")}]` : "";
      const data = [...n.attributes]
        .filter((a) => a.name.startsWith("data-kaiju") || a.name === "data-testid")
        .map((a) => `[${a.name}]`)
        .join("");
      parts.push(`${n.tagName.toLowerCase()}${id}${role}${label}${data}`);
    }
    return parts.join(" < ").slice(0, 400);
  };
  setInterval(() => {
    if (!document.body) return;
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (seen.has(node) || !node.textContent?.includes(phrase)) continue;
      seen.add(node);
      w.__reach.push({ type: "shown", t: Date.now(), where: describe(node.parentElement) });
    }
  }, 1_000);
}

function rand([min, max]: readonly [number, number]): number {
  return min + Math.floor(Math.random() * (max - min));
}

class Recorder {
  readonly records: FailureRecord[] = [];
  requests = 0;
  apiCalls = 0;
  turns = 0;
  harnessErrors = 0;

  add(r: Omit<FailureRecord, "at"> & { at?: string }): void {
    const rec: FailureRecord = { ...r, at: r.at ?? new Date().toISOString() };
    this.records.push(rec);
    console.log(`REACH ${JSON.stringify(rec)}`);
  }
}

/** Watches one page's network log and drains its probe. */
function watch(page: Page, session: number, rec: Recorder): () => Promise<void> {
  page.on("request", () => {
    rec.requests += 1;
  });
  page.on("requestfailed", (req) => {
    const text = req.failure()?.errorText ?? "?";
    rec.add({
      session,
      source: "browser",
      kind: kindOfFailureText(text),
      method: req.method(),
      route: routeOf(req.url()),
      detail: `${text} ${req.resourceType()}`,
    });
  });
  page.on("response", (res) => {
    if (res.status() >= 500) {
      rec.add({
        session,
        source: "browser",
        kind: "5xx",
        method: res.request().method(),
        route: routeOf(res.url()),
        status: res.status(),
      });
    }
  });
  return async () => {
    let items: Record<string, unknown>[] = [];
    try {
      items = await page.evaluate(() => {
        const w = window as unknown as { __reach?: Record<string, unknown>[] };
        return w.__reach ? w.__reach.splice(0) : [];
      });
    } catch {
      return; // navigating or closed: the next drain gets it (or the page's records are gone)
    }
    for (const i of items) {
      const at = new Date(Number(i["t"])).toISOString();
      if (i["type"] === "shown") {
        rec.add({ at, session, source: "dom", kind: "shown", detail: String(i["where"]) });
      } else {
        rec.add({
          at,
          session,
          source: "page-fetch",
          kind: kindOfRejection(String(i["name"]), Boolean(i["aborted"])),
          method: String(i["method"]),
          route: routeOf(String(i["url"])),
          detail: `${String(i["name"])}: ${String(i["message"])} online=${String(i["online"])} ${String(i["visible"])}`,
          ms: Number(i["ms"]),
        });
      }
    }
  };
}

async function apiRound(
  api: APIRequestContext,
  team: string | null,
  threadId: string | undefined,
  session: number,
  rec: Recorder,
): Promise<void> {
  const paths = ["/v1/me", "/v1/threads?limit=20"];
  if (threadId) paths.push(`/v1/threads/${threadId}?limit=50`);
  for (const path of paths) {
    rec.apiCalls += 1;
    const started = Date.now();
    try {
      const res = await api.get(path, {
        headers: team ? { "x-kaiju-team": team } : {},
        timeout: 60_000,
      });
      if (res.status() >= 500) {
        rec.add({
          session,
          source: "api",
          kind: "5xx",
          method: "GET",
          route: routeOf(path),
          status: res.status(),
        });
      }
      await res.dispose();
    } catch (err) {
      rec.add({
        session,
        source: "api",
        kind: "network",
        method: "GET",
        route: routeOf(path),
        detail:
          String((err as Error).message)
            .split("\n")[0]
            ?.slice(0, 200) ?? "?",
        ms: Date.now() - started,
      });
    }
  }
}

/** Opens and closes the side panels a member looks at: Threads and the context viewer. */
async function pokePanels(chat: Chat, page: Page): Promise<void> {
  await chat.openThreads();
  await chat.closeThreads();
  // The context viewer's read (GET /v1/threads/:id/context), from the page like the viewer does it,
  // with the page's fetch (so the probe sees it): the gauge's popup is not reliably clickable here.
  const thread = new URL(page.url()).searchParams.get("thread");
  if (!thread) return;
  await page.evaluate(
    async ({ id, teamKey }) => {
      const team = window.localStorage.getItem(teamKey);
      const res = await fetch(`/v1/threads/${encodeURIComponent(id)}/context`, {
        headers: team ? { "x-kaiju-team": team } : {},
        cache: "no-store",
      });
      await res.text();
    },
    { id: thread, teamKey: TEAM_KEY },
  );
}

async function session(
  browser: Browser,
  index: number,
  cond: Condition,
  until: number,
  rec: Recorder,
): Promise<void> {
  const context = await browser.newContext({ storageState: STORAGE_STATE });
  await context.addInitScript(pageProbe, UNREACHABLE);
  const page = await context.newPage();
  const drain = watch(page, index, rec);
  const chat = new Chat(page);
  const drainer = setInterval(() => void drain(), 3_000);
  let threadId: string | undefined;
  let apiTimer: NodeJS.Timeout | undefined;
  try {
    await chat.open();
    const team = await page.evaluate((k) => window.localStorage.getItem(k), TEAM_KEY);
    if (cond.apiEveryMs > 0) {
      let busy = false;
      apiTimer = setInterval(() => {
        if (busy) return;
        busy = true;
        void apiRound(context.request, team, threadId, index, rec).finally(() => {
          busy = false;
        });
      }, cond.apiEveryMs);
    }
    for (let turn = 0; Date.now() < until; turn += 1) {
      const heavy = turn % 4 === 3;
      try {
        threadId = await chat.ask(heavy ? HEAVY_PROMPT : SHORT_PROMPT);
        rec.turns += 1;
        await pokePanels(chat, page).catch(async (err: Error) => {
          console.log(`REACH-HARNESS s${index} panels: ${err.message.split("\n")[0]}`);
          await page.keyboard.press("Escape").catch(() => undefined);
        });
        if (cond.apiEveryMs === 0) await apiRound(context.request, team, threadId, index, rec);
      } catch (err) {
        rec.harnessErrors += 1;
        console.log(`REACH-HARNESS s${index} ${String((err as Error).message).split("\n")[0]}`);
        // A stuck page: start over on a fresh load (counts what the reload sees too).
        await page.goto("/").catch(() => undefined);
      }
      const gap = Math.min(rand(cond.gap), Math.max(0, until - Date.now()));
      console.log(
        `REACH-TURN s${index} ${new Date().toISOString()} turn=${turn} heavy=${heavy} gap=${gap}`,
      );
      await page.waitForTimeout(gap);
    }
  } finally {
    if (apiTimer) clearInterval(apiTimer);
    clearInterval(drainer);
    await drain();
    await chat.trashAll().catch(() => undefined);
    await context.close();
  }
}

for (const base of CONDITIONS) {
  test(`reach ${base.name}`, async ({ browser }) => {
    const minutes = Number(process.env["KAIJU_REACH_MINUTES"] ?? base.minutes);
    const sessions = Number(process.env["KAIJU_REACH_SESSIONS"] ?? 3);
    const cond = { ...base, minutes };
    test.setTimeout((minutes + 15) * 60_000);
    const rec = new Recorder();
    const started = new Date();
    const until = started.getTime() + minutes * 60_000;
    console.log(
      `REACH-START ${cond.name} ${started.toISOString()} sessions=${sessions} minutes=${minutes}`,
    );
    await Promise.all(
      Array.from({ length: sessions }, (_, i) =>
        // Staggered, so the sessions' turns don't line up.
        new Promise((r) => setTimeout(r, i * 7_000)).then(() =>
          session(browser, i, cond, until, rec),
        ),
      ),
    );
    console.log(
      `REACH-END ${cond.name} ${new Date().toISOString()} turns=${rec.turns} browserRequests=${rec.requests} apiCalls=${rec.apiCalls} harnessErrors=${rec.harnessErrors}`,
    );
    for (const line of summaryLines(cond.name, rec.records)) console.log(line);
  });
}
