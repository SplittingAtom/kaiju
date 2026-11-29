import { z } from "zod";

/**
 * The site's own HTTP API as a signed-in person (KOBE-797). Unlike `kaiju backup` and `restore`,
 * which work on the database, `kaiju workspace deletion-status` and `deletion-resume` act as a
 * Site admin through the API (spec delete-workspace §5.15), so the permission check, the approval
 * rule in the `teams` guard and the audit log apply exactly as in the Site console. The person is
 * whoever the session belongs to: a Better Auth session cookie copied from a signed-in browser.
 */

export interface SiteApiSettings {
  /** The site's public URL (`KAIJU_PUBLIC_URL`), an origin without a trailing slash. */
  readonly url: string;
  /** The value of the browser's session cookie (signed). Never logged or echoed. */
  readonly sessionToken: string;
}

type Env = Readonly<Record<string, string | undefined>>;

export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Better Auth's session cookie, plain and with the `__Secure-` prefix it uses over HTTPS. */
const COOKIE_NAMES = ["better-auth.session_token", "__Secure-better-auth.session_token"] as const;
/** A pasted `name=value` pair is accepted: the value is what counts. */
const PASTED_PAIR = /^(?:__Secure-)?better-auth\.session_token=(.*)$/;
/** One cookie value: printable ASCII without space, `"`, `,`, `;` or `\` (no header injection). */
const TOKEN = /^[A-Za-z0-9!#$%&'()*+\-./:<=>?@[\]^_`{|}~]{16,4096}$/;

/** The URL's parts, or null when it does not parse (zod runs refinements after a failed check). */
const partsOf = (u: string): URL | null => (URL.canParse(u) ? new URL(u) : null);

const urlSchema = z
  .url({ protocol: /^https?$/, error: "KAIJU_PUBLIC_URL must be the site's http(s) URL" })
  .refine((u) => {
    const url = partsOf(u);
    return url !== null && url.username === "" && url.password === "";
  }, "KAIJU_PUBLIC_URL must not contain credentials")
  .refine((u) => {
    const url = partsOf(u);
    return (
      url !== null && (url.pathname === "/" || url.pathname === "") && !url.search && !url.hash
    );
  }, "KAIJU_PUBLIC_URL must be an origin without a path");

function invalid(message: string): never {
  throw new Error(`Invalid configuration: ${message}`);
}

/** Reads the site's URL and the session token (from a file or the environment, never argv). */
export function readSiteApi(env: Env, readFile: (path: string) => string): SiteApiSettings {
  if (!env.KAIJU_PUBLIC_URL) {
    invalid("set KAIJU_PUBLIC_URL to the site's URL (https://kaiju.example.com)");
  }
  const url = urlSchema.safeParse(env.KAIJU_PUBLIC_URL);
  if (!url.success) invalid(url.error.issues[0]?.message ?? "KAIJU_PUBLIC_URL is invalid");
  const file = env.KAIJU_SESSION_TOKEN_FILE;
  const value = env.KAIJU_SESSION_TOKEN;
  if (file && value) invalid("set KAIJU_SESSION_TOKEN_FILE or KAIJU_SESSION_TOKEN, not both");
  if (!file && !value) {
    invalid(
      "set KAIJU_SESSION_TOKEN_FILE (or KAIJU_SESSION_TOKEN) to a Site admin's session cookie; see docs/install.md",
    );
  }
  let raw: string;
  try {
    raw = file ? readFile(file) : (value as string);
  } catch {
    invalid("KAIJU_SESSION_TOKEN_FILE could not be read");
  }
  const trimmed = raw.trim();
  const token = PASTED_PAIR.exec(trimmed)?.[1] ?? trimmed;
  if (!TOKEN.test(token)) {
    invalid(
      `${file ? "KAIJU_SESSION_TOKEN_FILE" : "KAIJU_SESSION_TOKEN"} must hold one session cookie value (no spaces, ; or line breaks)`,
    );
  }
  return { url: new URL(url.data).origin, sessionToken: token };
}

/** A warning when the session token would travel without TLS to another host (null when fine). */
export function siteApiWarning(url: string): string | null {
  const parsed = new URL(url);
  if (parsed.protocol === "https:" || LOCAL_HOSTS.has(parsed.hostname)) return null;
  return `WARNING: ${parsed.hostname} is reached without TLS; the session token crosses the network unencrypted`;
}

/** A refusal or failure of the site's API: the server's code and message, never the token. */
export class SiteApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "SiteApiError";
  }
}

export interface SiteApi {
  get(path: string): Promise<unknown>;
  post(path: string, body?: unknown): Promise<unknown>;
}

const ServerError = z.object({ code: z.string().max(100), message: z.string().max(2000) });

async function errorOf(res: Response): Promise<SiteApiError> {
  let parsed: z.infer<typeof ServerError> | undefined;
  try {
    const body = ServerError.safeParse(await res.json());
    if (body.success) parsed = body.data;
  } catch {
    // Not JSON (a proxy's error page): the status says enough.
  }
  if (res.status === 401) {
    return new SiteApiError(
      401,
      parsed?.code ?? "unauthenticated",
      "The session is not signed in (expired or signed out): copy a fresh session cookie from a browser signed in as a Site admin.",
    );
  }
  const code = parsed?.code ?? `http_${res.status}`;
  const message = parsed?.message ?? `The site answered HTTP ${res.status}.`;
  return new SiteApiError(res.status, code, `${message} (${res.status} ${code})`);
}

/** A network failure's code (ECONNREFUSED, ENOTFOUND, ...) or message; never request headers. */
function causeOf(err: unknown): string {
  const cause = (err as { cause?: { code?: unknown; message?: unknown } }).cause;
  if (typeof cause?.code === "string") return cause.code;
  if (typeof cause?.message === "string") return cause.message;
  return err instanceof Error ? err.message : String(err);
}

/** A client for `settings.url` that sends the session cookie, and the site's Origin on writes. */
export function siteApi(settings: SiteApiSettings, fetchImpl: Fetch = fetch): SiteApi {
  const cookie = COOKIE_NAMES.map((name) => `${name}=${settings.sessionToken}`).join("; ");
  const call = async (method: "GET" | "POST", path: string, body?: unknown) => {
    const headers: Record<string, string> = { cookie, accept: "application/json" };
    // State-changing calls must carry the site's own origin (the server's CSRF check).
    if (method === "POST") {
      headers.origin = settings.url;
      headers["content-type"] = "application/json";
    }
    let res: Response;
    try {
      res = await fetchImpl(`${settings.url}${path}`, {
        method,
        headers,
        redirect: "error",
        ...(method === "POST" ? { body: JSON.stringify(body ?? {}) } : {}),
      });
    } catch (err) {
      throw new SiteApiError(0, "unreachable", `Could not reach ${settings.url}: ${causeOf(err)}`);
    }
    if (!res.ok) throw await errorOf(res);
    return (await res.json()) as unknown;
  };
  return {
    get: (path) => call("GET", path),
    post: (path, body) => call("POST", path, body),
  };
}
