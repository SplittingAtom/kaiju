import { parseConnectorProtocol, type ConnectorProtocol } from "@kaiju/db";
import { z } from "zod";
import { readCapped } from "../http/read-capped.js";

/**
 * The server's client for the MCP proxy's probe endpoint (KOBE-101): the proxy fetches a
 * connector's live `tools/list` (and the `ui://` templates its tools name, KOBE-433) under the
 * address policy and size/time caps; the server only pins what comes back. Any failure to reach or understand the proxy is `proxy_unavailable`.
 */
export type ProbeFailure =
  | "url_not_allowed"
  | "forbidden_address"
  | "unreachable"
  | "timeout"
  | "auth_required"
  | "http_error"
  | "protocol_error"
  | "too_large"
  | "rpc_error"
  | "proxy_unavailable";

export type ProbeResult =
  | {
      readonly ok: true;
      readonly tools: readonly unknown[];
      /**
       * The `ui://` templates the tools name (KOBE-433), as the proxy read them (validated by
       * templates.ts). Absent when the prober did not report any (refresh then leaves them alone).
       */
      readonly uiResources?: readonly unknown[];
      /** The proxy skipped the template part (e.g. `resources/list` failed): templates stay. */
      readonly uiSkipped?: string;
      /**
       * The MCP protocol the probe's session negotiated (KOBE-1012); absent from a proxy older
       * than that (the stored record then stays as it is).
       */
      readonly protocol?: ConnectorProtocol;
      /**
       * The connector's skills (KOBE-1017, Skills over MCP), when the probe asked for them: the
       * entries as the proxy passed them on (checked again by the refresh), the ones it would
       * not pass on with why, and whether the listing was cut (partial).
       */
      readonly skills?: ProbedSkills;
      /** Why the probe has no skills (`legacy`, `not_declared`, or the failure that stopped it). */
      readonly skillsSkipped?: string;
    }
  | { readonly ok: false; readonly failure: ProbeFailure };

export interface ProbedSkills {
  readonly entries: readonly unknown[];
  readonly invalid: readonly unknown[];
  readonly truncated: boolean;
}

/** Whether a listed skill is still on the server (`skills/get`), or the check could not tell. */
export type SkillPresence = "present" | "gone" | "unknown";

/** One file of a skill as the proxy read it (size and digest checked by the proxy). */
export interface FetchedSkillFile {
  readonly uri: string;
  readonly digest: string;
  readonly size: number;
  readonly mimeType?: string;
  readonly bytes: Uint8Array;
}

/**
 * A skill's files (KOBE-1018, MS-4): the live entry `skills/get` answered and the files read, or
 * why not (the proxy's refusal, e.g. `file_not_in_manifest`, `skill_digest_mismatch`, or a probe
 * failure such as `auth_required`). The server verifies everything again.
 */
export type SkillFilesResult =
  | { readonly ok: true; readonly skill: unknown; readonly files: readonly FetchedSkillFile[] }
  | { readonly ok: false; readonly failure: string };

export interface ProbeOptions {
  /** Also list the connector's skills (KOBE-1017): only when its stored discover declares them. */
  readonly skills?: boolean;
}

/** KOBE-988: one connector prompt request through the proxy (`/internal/v1/prompts`). */
export type PromptCall =
  | { readonly method: "prompts/list" }
  | {
      readonly method: "prompts/get";
      readonly name: string;
      readonly arguments: Readonly<Record<string, string>>;
    }
  | {
      readonly method: "completion/complete";
      readonly name: string;
      readonly argument: { readonly name: string; readonly value: string };
      readonly context?: Readonly<Record<string, string>>;
    };

/**
 * The proxy's answer to a {@link PromptCall}, checked for shape only (entries are checked again
 * by the caller). `failure` is the proxy's failure code (`rpc_error` with the upstream's `code`,
 * `prompt_refused` with a `reason`), or `proxy_unavailable` when the proxy could not be asked.
 */
export type PromptAnswer =
  | {
      readonly ok: true;
      readonly prompts?: readonly unknown[];
      readonly invalid?: number;
      readonly truncated?: boolean;
      readonly text?: string;
      readonly values?: readonly string[];
      readonly hasMore?: boolean;
    }
  | {
      readonly ok: false;
      readonly failure: string;
      readonly code?: number;
      readonly reason?: string;
    };

/**
 * KOBE-1119 (RS-1; RS-2 serves it): one connector resource probe through the proxy
 * (`/internal/v1/resources`): the resource count (`resources/list`, at most 20 pages, entries
 * never passed on) or the templates (`resources/templates/list`, at most 20 pages and 200
 * entries, `_meta` and icons dropped, `ui://` left out by the proxy and refused again here).
 */
export type ResourceProbeCall =
  { readonly method: "resources/list" } | { readonly method: "resources/templates/list" };

/** The proxy's answer to a {@link ResourceProbeCall}, checked for shape only. */
export type ResourceProbeAnswer =
  | {
      readonly ok: true;
      readonly count?: number;
      readonly templates?: readonly unknown[];
      readonly invalid?: number;
      readonly truncated?: boolean;
    }
  | { readonly ok: false; readonly failure: string; readonly code?: number };

/** How a probe's secret is labelled for the proxy; both reach the upstream as a bearer token. */
export type ProbeCredentialKind = "api_key" | "access_token";

export interface ConnectorProbe {
  /**
   * `secret`: a site admin's key or OAuth access token (or the site key), for a connector that
   * needs one (sent to the proxy, never stored); `kind` says which (default `api_key`).
   * `connectorId`: the registered connector `url` belongs to; the proxy checks the URL against
   * the registry before it connects (KOBE-693).
   */
  probe(
    url: string,
    secret: string | undefined,
    connectorId: string,
    kind?: ProbeCredentialKind,
    options?: ProbeOptions,
  ): Promise<ProbeResult>;
  /**
   * KOBE-1017 (spec mcp-skills §5.5): `skills/get` for one skill missing from a listing, with
   * the probe credential, reading no file. `gone` only when the server answers that it does not
   * know the URI; anything else is `unknown` (the skill is kept). Absent: nothing is confirmed.
   */
  checkSkill?(
    url: string,
    secret: string | undefined,
    connectorId: string,
    kind: ProbeCredentialKind,
    uri: string,
  ): Promise<SkillPresence>;
  /**
   * KOBE-1018 (spec mcp-skills §6, MS-4): reads the files of one listed skill through the proxy's
   * `/internal/v1/skill-files`, with the probe credential; only when a Site admin opens the
   * skill's review. Absent: reviews cannot fetch (`proxy_unavailable`).
   */
  readSkillFiles?(
    url: string,
    secret: string | undefined,
    connectorId: string,
    kind: ProbeCredentialKind,
    uri: string,
    files: readonly string[],
  ): Promise<SkillFilesResult>;
  /**
   * KOBE-988: a prompt request (list, get, completion) with `secret` (the probe credential for a
   * listing; the member's own credential for get and completion). Absent: prompts are not asked.
   */
  prompts?(
    url: string,
    secret: string | undefined,
    connectorId: string,
    kind: ProbeCredentialKind,
    call: PromptCall,
  ): Promise<PromptAnswer>;
  /**
   * KOBE-1119: a resource probe with the probe credential (site key or a Site admin's own; never
   * a member's). Absent: resources are not probed.
   */
  resources?(
    url: string,
    secret: string | undefined,
    connectorId: string,
    kind: ProbeCredentialKind,
    call: ResourceProbeCall,
  ): Promise<ResourceProbeAnswer>;
}

const FAILURES = [
  "url_not_allowed",
  "forbidden_address",
  "unreachable",
  "timeout",
  "auth_required",
  "http_error",
  "protocol_error",
  "too_large",
  "rpc_error",
] as const;

const answerSchema = z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true),
    tools: z.array(z.unknown()),
    ui_resources: z.array(z.unknown()).optional(),
    ui_resources_skipped: z
      .string()
      .regex(/^[a-z_]{1,32}$/)
      .optional(),
    // Checked by parseConnectorProtocol: one it cannot read is ignored, not a failed probe.
    protocol: z.unknown().optional(),
    // KOBE-1016/1017: entries are checked again by the refresh (checkConnectorSkill).
    skills: z.array(z.unknown()).optional(),
    skills_invalid: z.array(z.unknown()).optional(),
    skills_truncated: z.literal(true).optional(),
    skills_skipped: z
      .string()
      .regex(/^[a-z_]{1,32}$/)
      .optional(),
  }),
  z.object({ ok: z.literal(false), failure: z.enum(FAILURES) }),
]);

/** The proxy caps an upstream call at 55 s by default; the server waits a little longer. */
export const PROBE_TIMEOUT_MS = 60_000;

export interface ProxyProbeOptions {
  /** The MCP proxy's base URL, e.g. http://kaiju-mcp-proxy. */
  readonly baseUrl: string;
  readonly internalKey: string;
  readonly timeoutMs: number;
  readonly fetch?: typeof fetch;
}

/**
 * Largest proxy answer the server reads (KOBE-884): the proxy passes on at most 12 MiB of template
 * text per probe, counted JSON-escaped (`UI_RESOURCES_MAX_TOTAL_BYTES` in mcp-proxy: four 3 MiB
 * templates; past it the template part is skipped), plus 8 MiB for the tools and the envelope, as
 * before. Reading it holds the chunks, their concatenation, the string and the parsed answer at
 * once: about 5x this, ~100 MiB at worst, briefly, per probe.
 */
export const PROBE_MAX_ANSWER_BYTES = 20 * 1024 * 1024;
/**
 * With skills (KOBE-1017): the proxy passes on at most 16 MiB of skill entries
 * (`SKILLS_LISTING_MAX_BYTES`) plus up to 200 refused entries, on top of the above.
 */
export const PROBE_MAX_ANSWER_BYTES_WITH_SKILLS = PROBE_MAX_ANSWER_BYTES + 20 * 1024 * 1024;

/** Largest prompt answer the server reads: 200 entries of at most 64 KiB, and the envelope. */
export const PROMPT_MAX_ANSWER_BYTES = 14 * 1024 * 1024;

const promptAnswerSchema = z.union([
  z.object({
    ok: z.literal(true),
    prompts: z.array(z.unknown()).max(200).optional(),
    invalid: z.number().int().nonnegative().optional(),
    truncated: z.boolean().optional(),
    text: z.string().optional(),
    values: z.array(z.string().max(1024)).max(100).optional(),
    has_more: z.boolean().optional(),
  }),
  z.object({
    ok: z.literal(false),
    failure: z.string().regex(/^[a-z_]{1,32}$/),
    code: z.number().int().optional(),
    reason: z
      .string()
      .regex(/^[a-z_]{1,32}$/)
      .optional(),
  }),
]);

/** Largest resource probe answer the server reads: 200 entries of at most 16 KiB, and the envelope. */
export const RESOURCE_PROBE_MAX_ANSWER_BYTES = 4 * 1024 * 1024;

const resourceAnswerSchema = z.union([
  z.object({
    ok: z.literal(true),
    count: z.number().int().nonnegative().optional(),
    templates: z.array(z.unknown()).max(200).optional(),
    invalid: z.number().int().nonnegative().optional(),
    truncated: z.boolean().optional(),
  }),
  z.object({
    ok: z.literal(false),
    failure: z.string().regex(/^[a-z_]{1,32}$/),
    code: z.number().int().optional(),
  }),
]);

const skillFilesAnswer = z.object({
  ok: z.boolean(),
  failure: z.string().optional(),
});

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

const skillFilesFull = z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true),
    skill: z.unknown(),
    files: z
      .array(
        z.object({
          uri: z.string().max(2048),
          digest: z.string().regex(/^sha256:[0-9a-f]{64}$/),
          size: z.number().int().nonnegative(),
          mimeType: z.string().max(256).optional(),
          base64: z.string().regex(BASE64),
        }),
      )
      .max(512),
  }),
  z.object({
    ok: z.literal(false),
    failure: z
      .string()
      .regex(/^[a-z_]{1,40}$/)
      .catch("proxy_unavailable"),
  }),
]);

/**
 * Largest skill-files answer the server reads (KOBE-1018): a skill of 16 MiB (MS-7) as base64
 * (~21.4 MiB) plus the entry and the envelope.
 */
export const SKILL_FILES_MAX_ANSWER_BYTES = 24 * 1024 * 1024;

export function createProxyProbe(options: ProxyProbeOptions): ConnectorProbe {
  const doFetch = options.fetch ?? fetch;
  const post = (path: string, body: Record<string, unknown>) =>
    doFetch(`${options.baseUrl}${path}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${options.internalKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(options.timeoutMs),
      redirect: "error",
    });
  const credentialOf = (secret: string | undefined, kind: ProbeCredentialKind) =>
    secret === undefined
      ? {}
      : kind === "access_token"
        ? { access_token: secret }
        : { api_key: secret };
  return {
    async probe(url, secret, connectorId, kind = "api_key", probeOptions = {}) {
      const base = { connector_id: connectorId, url, ...credentialOf(secret, kind) };
      const wantSkills = probeOptions.skills === true;
      try {
        // A proxy refuses fields it does not know (400): one older than KOBE-1016 the skills
        // option (skills then stay as they are), one older than KOBE-433 the templates too
        // (review LOW-1; without `uiResources` the refresh leaves the templates as they are).
        const attempts = [
          ...(wantSkills ? [{ ...base, ui_resources: true, skills: true }] : []),
          { ...base, ui_resources: true },
          base,
        ];
        let res = await post("/internal/v1/probe", attempts[0] ?? base);
        let attempt = 0;
        while (res.status === 400 && attempt < attempts.length - 1) {
          await res.body?.cancel();
          attempt += 1;
          res = await post("/internal/v1/probe", attempts[attempt] ?? base);
        }
        const skillsOutdated = wantSkills && attempt > 0;
        const outdated = attempt === attempts.length - 1 && attempts.length > 1;
        if (res.status !== 200) {
          await res.body?.cancel();
          return { ok: false, failure: "proxy_unavailable" };
        }
        const cap = wantSkills ? PROBE_MAX_ANSWER_BYTES_WITH_SKILLS : PROBE_MAX_ANSWER_BYTES;
        const text = await readCapped(res, cap);
        if (text === undefined) return { ok: false, failure: "too_large" };
        const parsed = answerSchema.safeParse(JSON.parse(text));
        if (!parsed.success) return { ok: false, failure: "proxy_unavailable" };
        if (!parsed.data.ok) return parsed.data;
        const { tools, ui_resources: uiResources, ui_resources_skipped: uiSkipped } = parsed.data;
        const protocol = parseConnectorProtocol(parsed.data.protocol);
        return {
          ok: true,
          tools,
          ...(protocol === undefined ? {} : { protocol }),
          ...(uiResources === undefined ? {} : { uiResources }),
          ...(outdated
            ? { uiSkipped: "proxy_outdated" }
            : uiSkipped === undefined
              ? {}
              : { uiSkipped }),
          ...(wantSkills ? skillsOf(parsed.data, skillsOutdated) : {}),
        };
      } catch {
        return { ok: false, failure: "proxy_unavailable" };
      }
    },
    async prompts(url, secret, connectorId, kind, call) {
      try {
        const res = await post("/internal/v1/prompts", {
          connector_id: connectorId,
          url,
          ...call,
          ...credentialOf(secret, kind),
        });
        if (res.status !== 200) {
          await res.body?.cancel();
          // A proxy older than KOBE-988 has no such route.
          return {
            ok: false,
            failure: res.status === 404 ? "proxy_outdated" : "proxy_unavailable",
          };
        }
        const text = await readCapped(res, PROMPT_MAX_ANSWER_BYTES);
        if (text === undefined) return { ok: false, failure: "too_large" };
        const parsed = promptAnswerSchema.safeParse(JSON.parse(text));
        if (!parsed.success) return { ok: false, failure: "proxy_unavailable" };
        const a = parsed.data;
        if (!a.ok) {
          return {
            ok: false,
            failure: a.failure,
            ...(a.code === undefined ? {} : { code: a.code }),
            ...(a.reason === undefined ? {} : { reason: a.reason }),
          };
        }
        return {
          ok: true,
          ...(a.prompts === undefined ? {} : { prompts: a.prompts }),
          ...(a.invalid === undefined ? {} : { invalid: a.invalid }),
          ...(a.truncated === undefined ? {} : { truncated: a.truncated }),
          ...(a.text === undefined ? {} : { text: a.text }),
          ...(a.values === undefined ? {} : { values: a.values }),
          ...(a.has_more === undefined ? {} : { hasMore: a.has_more }),
        };
      } catch {
        return { ok: false, failure: "proxy_unavailable" };
      }
    },
    async resources(url, secret, connectorId, kind, call) {
      try {
        const res = await post("/internal/v1/resources", {
          connector_id: connectorId,
          url,
          ...call,
          ...credentialOf(secret, kind),
        });
        if (res.status !== 200) {
          await res.body?.cancel();
          // A proxy older than KOBE-1119 (RS-2) has no such route.
          return {
            ok: false,
            failure: res.status === 404 ? "proxy_outdated" : "proxy_unavailable",
          };
        }
        const text = await readCapped(res, RESOURCE_PROBE_MAX_ANSWER_BYTES);
        if (text === undefined) return { ok: false, failure: "too_large" };
        const parsed = resourceAnswerSchema.safeParse(JSON.parse(text));
        if (!parsed.success) return { ok: false, failure: "proxy_unavailable" };
        const a = parsed.data;
        if (!a.ok) {
          return {
            ok: false,
            failure: a.failure,
            ...(a.code === undefined ? {} : { code: a.code }),
          };
        }
        return {
          ok: true,
          ...(a.count === undefined ? {} : { count: a.count }),
          ...(a.templates === undefined ? {} : { templates: a.templates }),
          ...(a.invalid === undefined ? {} : { invalid: a.invalid }),
          ...(a.truncated === undefined ? {} : { truncated: a.truncated }),
        };
      } catch {
        return { ok: false, failure: "proxy_unavailable" };
      }
    },
    async checkSkill(url, secret, connectorId, kind, uri) {
      try {
        const res = await post("/internal/v1/skill-files", {
          connector_id: connectorId,
          url,
          uri,
          files: [],
          ...credentialOf(secret, kind),
        });
        if (res.status !== 200) {
          await res.body?.cancel();
          return "unknown";
        }
        const text = await readCapped(res, PROBE_MAX_ANSWER_BYTES);
        const parsed = skillFilesAnswer.safeParse(
          text === undefined ? undefined : JSON.parse(text),
        );
        if (!parsed.success) return "unknown";
        if (parsed.data.ok) return "present";
        return parsed.data.failure === "skill_not_found" ? "gone" : "unknown";
      } catch {
        return "unknown";
      }
    },
    async readSkillFiles(url, secret, connectorId, kind, uri, files) {
      try {
        const res = await post("/internal/v1/skill-files", {
          connector_id: connectorId,
          url,
          uri,
          files: [...files],
          ...credentialOf(secret, kind),
        });
        if (res.status !== 200) {
          await res.body?.cancel();
          return { ok: false, failure: "proxy_unavailable" };
        }
        const text = await readCapped(res, SKILL_FILES_MAX_ANSWER_BYTES);
        if (text === undefined) return { ok: false, failure: "too_large" };
        const parsed = skillFilesFull.safeParse(JSON.parse(text));
        if (!parsed.success) return { ok: false, failure: "proxy_unavailable" };
        if (!parsed.data.ok) return { ok: false, failure: parsed.data.failure };
        return {
          ok: true,
          skill: parsed.data.skill,
          files: parsed.data.files.map((f) => ({
            uri: f.uri,
            digest: f.digest,
            size: f.size,
            ...(f.mimeType === undefined ? {} : { mimeType: f.mimeType }),
            bytes: new Uint8Array(Buffer.from(f.base64, "base64")),
          })),
        };
      } catch {
        return { ok: false, failure: "proxy_unavailable" };
      }
    },
  };
}

/** The skills part of a probe answer that asked for skills. */
function skillsOf(
  answer: {
    readonly skills?: unknown[] | undefined;
    readonly skills_invalid?: unknown[] | undefined;
    readonly skills_truncated?: true | undefined;
    readonly skills_skipped?: string | undefined;
  },
  outdated: boolean,
): Pick<Extract<ProbeResult, { ok: true }>, "skills" | "skillsSkipped"> {
  if (outdated) return { skillsSkipped: "proxy_outdated" };
  if (answer.skills === undefined) {
    return { skillsSkipped: answer.skills_skipped ?? "proxy_outdated" };
  }
  return {
    skills: {
      entries: answer.skills,
      invalid: answer.skills_invalid ?? [],
      truncated: answer.skills_truncated === true,
    },
  };
}

/** Used when no proxy is configured: registering works, pinning reports it cannot run. */
export const NO_PROBE: ConnectorProbe = {
  probe: () => Promise.resolve({ ok: false, failure: "proxy_unavailable" }),
};
