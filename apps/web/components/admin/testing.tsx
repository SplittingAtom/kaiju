import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { vi } from "vitest";
import type { SiteAccess, TeamAccess } from "../../lib/admin/nav/types";
import { ConsoleAccessContext } from "./console-context";

export interface RecordedCall {
  readonly method: string;
  readonly url: string;
  readonly headers: Headers;
  readonly body: unknown;
}

type Reply = readonly [number, unknown?];

/**
 * Stubs global fetch with routes "METHOD /path" → reply (or a list of replies, used in turn; the
 * last repeats). Unrouted requests get a 404 so a wrong URL fails the test visibly.
 */
export function stubApi(routes: Record<string, Reply | readonly Reply[]>): RecordedCall[] {
  const calls: RecordedCall[] = [];
  const served = new Map<string, number>();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const method = init.method ?? "GET";
      const key = `${method} ${url}`;
      calls.push({ method, url, headers: new Headers(init.headers), body: init.body });
      const route = routes[key];
      if (route === undefined) {
        return new Response(JSON.stringify({ code: "not_found", message: `unrouted ${key}` }), {
          status: 404,
        });
      }
      const replies = (Array.isArray(route[0]) ? route : [route]) as readonly Reply[];
      const n = served.get(key) ?? 0;
      served.set(key, n + 1);
      const [status, body] = replies[Math.min(n, replies.length - 1)] ?? [500];
      const payload =
        body === undefined
          ? null
          : body instanceof Uint8Array
            ? (body as Uint8Array<ArrayBuffer>)
            : JSON.stringify(body);
      return new Response(payload, { status });
    }),
  );
  return calls;
}

/** Holds the stubbed answer to `METHOD url` back until the returned function is called; `lost`: none comes. */
export function holdApi(key: string, lost = false): () => void {
  const answer = globalThis.fetch;
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    if (`${init.method ?? "GET"} ${url}` === key) {
      await held;
      if (lost) throw new TypeError("network");
    }
    return answer(url, init);
  });
  return () => release();
}

/**
 * Console and My-area pages ask in their own dialog (`useConfirm`, KOBE-294..296): the native
 * `window.confirm` must never be used there, so it fails the test. Call it in `beforeEach`.
 */
export function forbidNativeConfirm(): void {
  vi.stubGlobal(
    "confirm",
    vi.fn(() => {
      throw new Error("window.confirm used: console pages ask with useConfirm()");
    }),
  );
}

export const ME = { id: "u-me", name: "Ada", email: "ada@x.io" };

export function renderSite(
  ui: ReactElement,
  siteRole: SiteAccess["siteRole"] = "admin",
  grants?: SiteAccess["grants"],
) {
  const access: SiteAccess = {
    console: "site",
    user: ME,
    siteRole,
    ...(grants === undefined ? {} : { grants }),
  };
  return render(<ConsoleAccessContext.Provider value={access}>{ui}</ConsoleAccessContext.Provider>);
}

export const TEAM = { id: "t-1", slug: "fin", name: "Finance" };

const ADMIN_PERMISSIONS = [
  "team.members.manage",
  "team.agents.build",
  "team.agents.suspend",
  "team.audit.read",
];

export function renderTeam(
  ui: ReactElement,
  {
    role = "team_admin",
    permissions = ADMIN_PERMISSIONS,
    siteAdmin,
  }: {
    role?: TeamAccess["role"];
    permissions?: readonly string[];
    siteAdmin?: boolean;
  } = {},
) {
  const access: TeamAccess = {
    console: "team",
    user: ME,
    team: TEAM,
    role,
    permissions,
    ...(siteAdmin === undefined ? {} : { siteAdmin }),
  };
  return render(<ConsoleAccessContext.Provider value={access}>{ui}</ConsoleAccessContext.Provider>);
}

export function summary(of: RecordedCall[]): string[] {
  return of.map((c) => `${c.method} ${c.url}`);
}

/**
 * Answers the console's confirm dialog (`useConfirm`, KOBE-294): waits for the question, then
 * presses `button` (the action's own label, or "Cancel"). Returns the dialog's description text.
 */
export async function answerConfirm(
  question: string | RegExp,
  button: string | RegExp,
): Promise<string> {
  const dialog = await screen.findByRole("alertdialog", { name: question });
  const text = dialog.textContent ?? "";
  await userEvent.click(within(dialog).getByRole("button", { name: button }));
  return text;
}
