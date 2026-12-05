import { Readable } from "node:stream";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import { Hono, type Context } from "hono";
import { z } from "zod";
import {
  MODEL_LOGO_MAX_BYTES,
  bundledModelLogoIdSchema,
  modelLogoTargetSchema,
  type BundledModelLogoId,
  type ModelLogoTarget,
} from "@kaiju/protocol";
import type { AuthVariables } from "../auth/session.js";
import { requireSitePermission } from "../authz/middleware.js";
import { sha256Hex } from "../branding/store.js";
import type { ServerDeps } from "../deps.js";
import { readCappedStream } from "../http/read-capped.js";
import { readJson } from "../http/request.js";
import { inspectModelLogo } from "../models/logo-image.js";
import { changeLogo, logoOf, readLogoFile, type LogoChange } from "../models/logos.js";
import { aliasSchema, providerIdSchema } from "../models/schemas.js";
import { openUpload } from "../uploads/parse.js";

/**
 * Model and provider logos (KOBE-892). Site admins (`site.models.manage`) choose another bundled
 * icon, upload a PNG or SVG (the site logo's rules, theming §2.1), or go back to automatic, per
 * provider or catalog model; every change is audited (`models.logo.changed`). Any signed-in user
 * may fetch an uploaded logo (the model picker shows them), served with the site logo's headers.
 */

/** Theming TH8: a logo never runs anything, even when opened directly. */
const ASSET_CSP = "default-src 'none'; style-src 'unsafe-inline'; sandbox";
/** Private: the file sits behind the session, so shared caches keep no copy. */
const IMMUTABLE = "private, max-age=31536000, immutable";
const MULTIPART_OVERHEAD = 16 * 1024;

type Status = 400 | 404 | 411 | 413 | 415 | 422;
const fail = (c: Context, status: Status, code: string, message: string) =>
  c.json({ code, message }, status);
const notFound = (c: Context) =>
  fail(c, 404, "not_found", "That provider or model is not configured.");

/** The `:target` and `:id` of the path, checked; undefined when either is not one. */
function targetOf(c: Context): { target: ModelLogoTarget; id: string } | undefined {
  const target = modelLogoTargetSchema.safeParse(c.req.param("target"));
  if (!target.success) return undefined;
  const id = (target.data === "provider" ? providerIdSchema : aliasSchema).safeParse(
    c.req.param("id"),
  );
  return id.success ? { target: target.data, id: id.data } : undefined;
}

/** Whether `If-None-Match` names `etag`. */
function ifNoneMatch(header: string | undefined, etag: string): boolean {
  if (!header) return false;
  return header
    .split(",")
    .map((t) => t.trim().replace(/^W\//, ""))
    .some((t) => t === "*" || t === etag);
}

/** `GET /v1/model-logos/:target/:id`: an uploaded logo's file (any signed-in user). */
export function modelLogoFileRoutes(deps: ServerDeps): Hono<{ Variables: AuthVariables }> {
  const app = new Hono<{ Variables: AuthVariables }>();
  const db = deps.database.db;
  app.get("/:target/:id", async (c) => {
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Content-Security-Policy", ASSET_CSP);
    const where = targetOf(c);
    const file = where ? await readLogoFile(db, where.target, where.id) : undefined;
    if (!file) return fail(c, 404, "not_found", "No such logo.");
    const etag = `"${file.sha256}"`;
    c.header("ETag", etag);
    c.header("Cache-Control", c.req.query("v") === file.sha256 ? IMMUTABLE : "no-cache");
    if (ifNoneMatch(c.req.header("if-none-match"), etag)) return c.body(null, 304);
    c.header("Content-Type", file.contentType);
    return c.body(new Uint8Array(file.bytes), 200);
  });
  return app;
}

export const chooseLogoSchema = z.strictObject({ icon: bundledModelLogoIdSchema });

/** Reads the one file of a multipart upload, capped; a refusal response otherwise. */
async function readOneFile(
  c: Context,
): Promise<{ ok: true; bytes: Buffer } | { ok: false; response: Response }> {
  const refuse = (status: Status, code: string, message: string) => ({
    ok: false as const,
    response: fail(c, status, code, message),
  });
  const tooLarge = () =>
    refuse(
      413,
      "file_too_large",
      `Logos over ${MODEL_LOGO_MAX_BYTES / 1024} KiB are not accepted.`,
    );
  if (!c.req.header("content-type")?.toLowerCase().startsWith("multipart/form-data")) {
    return refuse(415, "invalid_request", "Send multipart/form-data with one file.");
  }
  // Refused before a byte of the body is read.
  const length = Number(c.req.header("content-length") ?? "NaN");
  if (!Number.isSafeInteger(length) || length < 0) {
    return refuse(411, "invalid_request", "Content-Length is required.");
  }
  if (length > MODEL_LOGO_MAX_BYTES + MULTIPART_OVERHEAD) return tooLarge();
  const body = c.req.raw.body;
  if (!body) return refuse(400, "invalid_request", "Malformed upload.");
  const opened = await openUpload(
    c.req.header("content-type"),
    Readable.fromWeb(body as WebReadableStream<Uint8Array>),
    z.strictObject({}),
  );
  if (!opened.ok) return refuse(400, "invalid_request", opened.reason);
  const bytes = await readCappedStream(opened.upload.file, MODEL_LOGO_MAX_BYTES);
  if (bytes === undefined) return tooLarge();
  const finished = await opened.upload.finished.catch(() => null);
  if (finished === null) return refuse(400, "invalid_request", "The multipart body is malformed.");
  if (finished.extra) return refuse(400, "invalid_request", "Send exactly one file.");
  if (bytes.length === 0) return refuse(400, "invalid_request", "The file is empty.");
  return { ok: true, bytes };
}

/** The admin routes under `/v1/site/models/logos` (`site.models.manage`). */
export function siteModelLogoRoutes(deps: ServerDeps): Hono<{ Variables: AuthVariables }> {
  const app = new Hono<{ Variables: AuthVariables }>();
  const db = deps.database.db;
  app.use(requireSitePermission("site.models.manage"));

  const apply = async (c: Context<{ Variables: AuthVariables }>, change: LogoChange) => {
    const where = targetOf(c);
    if (!where) return notFound(c);
    if (!(await changeLogo(db, where.target, where.id, change, c.get("user").id))) {
      return notFound(c);
    }
    const logo = await logoOf(db, where.target, where.id);
    return logo ? c.json({ logo }) : notFound(c);
  };

  /** Another bundled icon: `{"icon": "<id>"}`. */
  app.put("/:target/:id", async (c) => {
    const parsed = chooseLogoSchema.safeParse(await readJson(c, null));
    if (!parsed.success) {
      return fail(c, 400, "invalid_request", 'Send {"icon": "<a bundled icon id>"}.');
    }
    return apply(c, { icon: parsed.data.icon as BundledModelLogoId });
  });

  /** An uploaded PNG or SVG (multipart, one file, at most 256 KiB and 512 px a side). */
  app.put("/:target/:id/file", async (c) => {
    if (!targetOf(c)) return notFound(c);
    const read = await readOneFile(c);
    if (!read.ok) return read.response;
    const image = inspectModelLogo(read.bytes);
    if (!image.ok) return fail(c, image.status, image.code, image.message);
    return apply(c, {
      file: {
        bytes: read.bytes,
        contentType: image.contentType,
        sha256: sha256Hex(read.bytes),
        width: image.width,
        height: image.height,
      },
    });
  });

  /** Back to the automatic logo. */
  app.delete("/:target/:id", (c) => apply(c, { reset: true }));

  return app;
}
