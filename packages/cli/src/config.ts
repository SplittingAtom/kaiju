import { readFileSync } from "node:fs";
import { parseArgs, type ParseArgsOptionsConfig } from "node:util";
import { adoptLegacyEnv, legacyEnvMessage } from "@kaiju/protocol/legacy-env";
import { z } from "zod";
import { parseKeyMaterial } from "./crypto.js";
import { readSiteApi, type SiteApiSettings } from "./site-api.js";

export const USAGE = `Usage:
  kaiju backup  --out <new directory> [--no-objects]
  kaiju restore --from <backup directory> [--allow-object-mismatch] [--no-objects]
               [--operator <name>] [--expect-audit-head <seq>:<sha256>]
  kaiju projects restricted [--json]
  kaiju sso allow-local-sign-in [--operator <name>]
  kaiju workspace deletion-status [<slug or id>] [--all] [--json] [--insecure-http]
  kaiju workspace deletion-resume <slug or id> [--insecure-http]

  --operator           recorded as who ran the restore (default: the OS user)
  --expect-audit-head  an audit chain head recorded off the box (server log, SIEM); the restore
                       fails unless the restored chain contains it
  projects restricted  read-only dry-run before the upgrade that removes restricted project
                       visibility (KOBE-587): lists every restricted project and its members
  sso allow-local-sign-in
                       break-glass (KOBE-774): stops requiring single sign-on, so password and
                       passkey sign-in work again; audited with --operator (default: OS user)
  workspace deletion-status
                       a workspace deletion's state, step, counts, halt and last error (without
                       a slug: every deletion requested, pending or running; --all adds deleted
                       workspaces); read-only
  workspace deletion-resume
                       resumes a halted deletion (the Site console's Confirm deletion), as the
                       Site admin whose session is given; the approval rule and audit apply.
                       Requests, approvals and cancels are made in the Site console only

Environment:
  both     KAIJU_BACKUP_KEY_FILE      file with the backup key (openssl rand -base64 32), or
           KAIJU_BACKUP_KEY           the key itself; encrypts and signs backups. Keep it safe:
                                     without it a backup cannot be restored
  backup, projects
           KAIJU_BACKUP_DATABASE_URL  role with BYPASSRLS (or superuser) that can read every table
  restore, sso
           KAIJU_DB_MIGRATE_URL       the owner role (the chart's migrate-url), never the app role
  both     KAIJU_S3_BUCKET, KAIJU_S3_ENDPOINT, KAIJU_S3_REGION, KAIJU_S3_PREFIX,
           KAIJU_S3_FORCE_PATH_STYLE, KAIJU_S3_ACCESS_KEY_ID, KAIJU_S3_SECRET_ACCESS_KEY
           KAIJU_PG_BIN_DIR           directory with pg_dump, pg_restore and psql (default: PATH)
  restore  KAIJU_TMPDIR               where the decrypted dump is held during the restore
                                     (default: OS temp dir; use a memory-backed volume)
  workspace
           KAIJU_PUBLIC_URL           the site's URL (https://kaiju.example.com)
           KAIJU_SESSION_TOKEN_FILE   file with a Site admin's session cookie value, or
           KAIJU_SESSION_TOKEN        the value itself (never on the command line)
           KAIJU_API_URL              where to send requests, e.g. a port-forward
                                     (http://localhost:8080); default KAIJU_PUBLIC_URL.
                                     Plain http to another host needs --insecure-http

See docs/backup-restore.md.`;

export interface S3Settings {
  readonly endpoint: string;
  readonly region: string;
  readonly bucket: string;
  readonly prefix: string;
  readonly forcePathStyle: boolean;
  /** Absent: the AWS SDK's default credential chain. */
  readonly credentials: { readonly accessKeyId: string; readonly secretAccessKey: string } | null;
}

export interface BackupCommand {
  readonly command: "backup";
  readonly out: string;
  readonly databaseUrl: string;
  readonly s3: S3Settings | null;
  readonly pgBinDir: string | undefined;
  readonly key: Buffer;
}

export interface RestoreCommand {
  readonly command: "restore";
  readonly from: string;
  readonly databaseUrl: string;
  readonly s3: S3Settings | null;
  /** Proceed although bucket objects are missing or differ from the backup's listing. */
  readonly allowObjectMismatch: boolean;
  /** Skip object verification entirely (operator passed --no-objects). */
  readonly skipObjects: boolean;
  readonly pgBinDir: string | undefined;
  readonly tmpDir: string | undefined;
  readonly key: Buffer;
  readonly operator: string | undefined;
  readonly expectAuditHead: { readonly seq: number; readonly hash: string } | undefined;
}

/** `kaiju projects restricted` (KOBE-587): read-only, no backup key or object storage needed. */
export interface ProjectsRestrictedCommand {
  readonly command: "projects-restricted";
  readonly databaseUrl: string;
  readonly json: boolean;
}

/** `kaiju sso allow-local-sign-in` (KOBE-774): the owner role; no backup key or object storage. */
export interface SsoAllowLocalSignInCommand {
  readonly command: "sso-allow-local-sign-in";
  readonly databaseUrl: string;
  readonly operator: string | undefined;
}

/** `kaiju workspace deletion-status` (KOBE-797): the site's API as a Site admin; read-only. */
export interface WorkspaceDeletionStatusCommand {
  readonly command: "workspace-deletion-status";
  /** A slug or team id; undefined lists the deletions in progress (with `all`, deleted ones too). */
  readonly target: string | undefined;
  readonly json: boolean;
  readonly all: boolean;
  readonly api: SiteApiSettings;
}

/** `kaiju workspace deletion-resume` (KOBE-797): the API's `/confirm` as a Site admin. */
export interface WorkspaceDeletionResumeCommand {
  readonly command: "workspace-deletion-resume";
  readonly target: string;
  readonly api: SiteApiSettings;
}

export type DatabaseCommand =
  BackupCommand | RestoreCommand | ProjectsRestrictedCommand | SsoAllowLocalSignInCommand;

export type Command =
  DatabaseCommand | WorkspaceDeletionStatusCommand | WorkspaceDeletionResumeCommand;

const OPERATOR = /^[A-Za-z0-9._@-]{1,64}$/;

type Env = Readonly<Record<string, string | undefined>>;

const postgresUrl = (name: string) =>
  z
    .url({ protocol: /^postgres(ql)?$/, error: `${name} must be a postgres:// URL` })
    .refine(
      (u) => !new URL(u).searchParams.has("password"),
      "put the password in the user-info part (postgres://user:password@host), not in ?password=",
    );

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", ""]);
const TLS_MODES = new Set(["require", "verify-ca", "verify-full"]);

/** A warning when a remote database is reached without TLS required (null when fine). */
export function tlsWarning(databaseUrl: string): string | null {
  const url = new URL(databaseUrl);
  if (LOCAL_HOSTS.has(url.hostname) || url.searchParams.has("host")) return null;
  const mode = url.searchParams.get("sslmode") ?? "";
  if (TLS_MODES.has(mode)) return null;
  return `WARNING: ${url.hostname} is reached without sslmode=require (or verify-full); backup data and credentials may cross the network unencrypted`;
}

const s3Schema = z.object({
  KAIJU_S3_ENDPOINT: z
    .union([z.literal(""), z.url({ protocol: /^https?$/ })])
    .refine(
      (u) => u === "" || (new URL(u).username === "" && new URL(u).password === ""),
      "must not contain credentials (use KAIJU_S3_ACCESS_KEY_ID / KAIJU_S3_SECRET_ACCESS_KEY)",
    )
    .default(""),
  KAIJU_S3_REGION: z.string().min(1).default("us-east-1"),
  KAIJU_S3_BUCKET: z.string().min(1).max(255),
  KAIJU_S3_PREFIX: z.string().max(1024).default(""),
  KAIJU_S3_FORCE_PATH_STYLE: z.enum(["true", "false"]).default("true"),
  KAIJU_S3_ACCESS_KEY_ID: z.string().min(1).optional(),
  KAIJU_S3_SECRET_ACCESS_KEY: z.string().min(1).optional(),
});

/** Messages name the setting only, never its value (secrets must not reach logs). */
function fail(error: z.ZodError): never {
  const issues = error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
  throw new Error(`Invalid configuration: ${issues}`);
}

function readS3(env: Env): S3Settings | null {
  if (!env.KAIJU_S3_BUCKET) return null;
  const parsed = s3Schema.safeParse(env);
  if (!parsed.success) fail(parsed.error);
  const s = parsed.data;
  if (Boolean(s.KAIJU_S3_ACCESS_KEY_ID) !== Boolean(s.KAIJU_S3_SECRET_ACCESS_KEY)) {
    throw new Error(
      "Invalid configuration: set both KAIJU_S3_ACCESS_KEY_ID and KAIJU_S3_SECRET_ACCESS_KEY, or neither",
    );
  }
  return {
    endpoint: s.KAIJU_S3_ENDPOINT,
    region: s.KAIJU_S3_REGION,
    bucket: s.KAIJU_S3_BUCKET,
    prefix: s.KAIJU_S3_PREFIX,
    forcePathStyle: s.KAIJU_S3_FORCE_PATH_STYLE === "true",
    credentials:
      s.KAIJU_S3_ACCESS_KEY_ID && s.KAIJU_S3_SECRET_ACCESS_KEY
        ? { accessKeyId: s.KAIJU_S3_ACCESS_KEY_ID, secretAccessKey: s.KAIJU_S3_SECRET_ACCESS_KEY }
        : null,
  };
}

function readUrl(env: Env, name: string): string {
  const parsed = z.object({ [name]: postgresUrl(name) }).safeParse(env);
  if (!parsed.success) fail(parsed.error);
  return parsed.data[name] as string;
}

/** A warning when the key file is readable by group or others (null when private). */
export function keyFileWarning(env: Env, statMode: (path: string) => number): string | null {
  const file = env.KAIJU_BACKUP_KEY_FILE;
  if (!file) return null;
  let mode: number;
  try {
    mode = statMode(file);
  } catch {
    return null; // readBackupKey reports an unreadable file
  }
  return (mode & 0o077) === 0
    ? null
    : `WARNING: KAIJU_BACKUP_KEY_FILE is readable by group or others (mode ${(mode & 0o777).toString(8)}); chmod 600 it`;
}

/** The operator's backup key: from a file or the environment, never from the command line. */
export function readBackupKey(env: Env, readKeyFile: (path: string) => string): Buffer {
  const file = env.KAIJU_BACKUP_KEY_FILE;
  const value = env.KAIJU_BACKUP_KEY;
  if (file && value) {
    throw new Error(
      "Invalid configuration: set KAIJU_BACKUP_KEY_FILE or KAIJU_BACKUP_KEY, not both",
    );
  }
  if (!file && !value) {
    throw new Error(
      "Invalid configuration: backups are always encrypted and signed; set KAIJU_BACKUP_KEY_FILE (or KAIJU_BACKUP_KEY) to a key from `openssl rand -base64 32`",
    );
  }
  let text: string;
  try {
    text = file ? readKeyFile(file) : (value as string);
  } catch {
    throw new Error("Invalid configuration: KAIJU_BACKUP_KEY_FILE could not be read");
  }
  try {
    return parseKeyMaterial(text);
  } catch (err) {
    throw new Error(
      `Invalid configuration: ${file ? "KAIJU_BACKUP_KEY_FILE" : "KAIJU_BACKUP_KEY"}: ${(err as Error).message}`,
      { cause: err },
    );
  }
}

function usageError(message: string): Error {
  return new Error(`${message}\n\n${USAGE}`);
}

function parseFlags(args: readonly string[], options: ParseArgsOptionsConfig) {
  try {
    return parseArgs({ args: [...args], options, strict: true, allowPositionals: false }).values;
  } catch (err) {
    throw usageError((err as Error).message);
  }
}

function parseWithPositionals(args: readonly string[], options: ParseArgsOptionsConfig) {
  try {
    return parseArgs({ args: [...args], options, strict: true, allowPositionals: true });
  } catch (err) {
    throw usageError((err as Error).message);
  }
}

/** A Workspace slug or a team id, as `kaiju workspace` takes it. */
const WORKSPACE_TARGET =
  /^(?:[a-z0-9][a-z0-9-]{0,62}|[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12})$/;

/**
 * `kaiju workspace deletion-status [<slug>] [--json]` and `deletion-resume <slug>` (KOBE-797).
 * There is deliberately no subcommand to request, approve, deny, withdraw or cancel a deletion
 * (spec delete-workspace §5.15): those stay in the Site console.
 */
function parseWorkspace(
  rest: readonly string[],
  env: Env,
  readFile: (path: string) => string,
): WorkspaceDeletionStatusCommand | WorkspaceDeletionResumeCommand {
  const [sub, ...args] = rest;
  if (sub === "deletion-status") {
    const parsed = parseWithPositionals(args, {
      json: { type: "boolean", default: false },
      all: { type: "boolean", default: false },
      "insecure-http": { type: "boolean", default: false },
    });
    if (parsed.positionals.length > 1)
      throw usageError("deletion-status takes at most one workspace");
    const target = parsed.positionals[0];
    if (target !== undefined && !WORKSPACE_TARGET.test(target)) {
      throw usageError("deletion-status: give a workspace slug or id");
    }
    return {
      command: "workspace-deletion-status",
      target,
      json: parsed.values.json === true,
      all: parsed.values.all === true,
      api: readSiteApi(env, readFile, { insecureHttp: parsed.values["insecure-http"] === true }),
    };
  }
  if (sub === "deletion-resume") {
    const parsed = parseWithPositionals(args, {
      "insecure-http": { type: "boolean", default: false },
    });
    const [target, ...extra] = parsed.positionals;
    if (target === undefined || extra.length > 0) {
      throw usageError("deletion-resume needs exactly one workspace slug or id");
    }
    if (!WORKSPACE_TARGET.test(target))
      throw usageError("deletion-resume: give a workspace slug or id");
    return {
      command: "workspace-deletion-resume",
      target,
      api: readSiteApi(env, readFile, { insecureHttp: parsed.values["insecure-http"] === true }),
    };
  }
  throw usageError(
    "workspace needs a subcommand: workspace deletion-status or workspace deletion-resume",
  );
}

/**
 * First thing in `main` (KOBE-748): the old KOBE_* names move to KAIJU_* in `env` for one release
 * (the new name wins when both are set), with one warning naming them, never their values.
 */
export function adoptEnv(
  env: Record<string, string | undefined>,
  log: (line: string) => void,
): void {
  const message = legacyEnvMessage(adoptLegacyEnv(env));
  if (message !== undefined) log(`warning: ${message}`);
}

export function parseCommand(
  argv: readonly string[],
  env: Env,
  readKeyFile: (path: string) => string = (path) => readFileSync(path, "utf8"),
): Command {
  const [command, ...rest] = argv;
  const pgBinDir = env.KAIJU_PG_BIN_DIR || undefined;
  if (command === "backup") {
    const flags = parseFlags(rest, {
      out: { type: "string" },
      "no-objects": { type: "boolean", default: false },
    });
    if (typeof flags.out !== "string" || flags.out === "")
      throw usageError("backup needs --out <dir>");
    const s3 = readS3(env);
    if (!s3 && flags["no-objects"] !== true) {
      throw usageError(
        "Object storage is not configured: set KAIJU_S3_BUCKET (and KAIJU_S3_ENDPOINT, credentials), or pass --no-objects to back up Postgres only",
      );
    }
    return {
      command,
      out: flags.out,
      databaseUrl: readUrl(env, "KAIJU_BACKUP_DATABASE_URL"),
      s3: flags["no-objects"] === true ? null : s3,
      pgBinDir,
      key: readBackupKey(env, readKeyFile),
    };
  }
  if (command === "restore") {
    const flags = parseFlags(rest, {
      from: { type: "string" },
      "allow-object-mismatch": { type: "boolean", default: false },
      "no-objects": { type: "boolean", default: false },
      operator: { type: "string" },
      "expect-audit-head": { type: "string" },
    });
    if (typeof flags.from !== "string" || flags.from === "") {
      throw usageError("restore needs --from <dir>");
    }
    const operator = typeof flags.operator === "string" ? flags.operator : undefined;
    if (operator !== undefined && !OPERATOR.test(operator)) {
      throw usageError("--operator: use 1-64 letters, digits, . _ @ -");
    }
    const head =
      typeof flags["expect-audit-head"] === "string"
        ? /^(\d{1,15}):([0-9a-f]{64})$/.exec(flags["expect-audit-head"])
        : undefined;
    if (head === null) throw usageError("--expect-audit-head: give <seq>:<64 hex digits>");
    return {
      command,
      from: flags.from,
      databaseUrl: readUrl(env, "KAIJU_DB_MIGRATE_URL"),
      s3: flags["no-objects"] === true ? null : readS3(env),
      allowObjectMismatch: flags["allow-object-mismatch"] === true,
      skipObjects: flags["no-objects"] === true,
      pgBinDir,
      tmpDir: env.KAIJU_TMPDIR || undefined,
      key: readBackupKey(env, readKeyFile),
      operator,
      expectAuditHead: head ? { seq: Number(head[1]), hash: head[2] ?? "" } : undefined,
    };
  }
  if (command === "projects") {
    const [sub, ...flagArgs] = rest;
    if (sub !== "restricted") throw usageError("projects needs a subcommand: projects restricted");
    const flags = parseFlags(flagArgs, { json: { type: "boolean", default: false } });
    return {
      command: "projects-restricted",
      databaseUrl: readUrl(env, "KAIJU_BACKUP_DATABASE_URL"),
      json: flags.json === true,
    };
  }
  if (command === "sso") {
    const [sub, ...flagArgs] = rest;
    if (sub !== "allow-local-sign-in") {
      throw usageError("sso needs a subcommand: sso allow-local-sign-in");
    }
    const flags = parseFlags(flagArgs, { operator: { type: "string" } });
    const operator = typeof flags.operator === "string" ? flags.operator : undefined;
    if (operator !== undefined && !OPERATOR.test(operator)) {
      throw usageError("--operator: use 1-64 letters, digits, . _ @ -");
    }
    return {
      command: "sso-allow-local-sign-in",
      databaseUrl: readUrl(env, "KAIJU_DB_MIGRATE_URL"),
      operator,
    };
  }
  if (command === "workspace") return parseWorkspace(rest, env, readKeyFile);
  throw usageError(command ? `Unknown command "${command}"` : "No command given");
}
