/**
 * Workspace files in the artifact column (KOBE-268): tab ids, how a file is previewed (by its
 * extension), the size caps and the frame URL. Pure; the viewer is `components/files/file-tab.tsx`.
 */

import { formatBytes } from "./format";

/** File tabs share the column's open set with artifact tabs (uuids), so they carry a prefix. */
const FILE_TAB_PREFIX = "file:";
/** The protocol's `WORKSPACE_PATH_MAX_BYTES`, counted in characters here (the server checks). */
const PATH_MAX = 1024;

/** Text previews (Markdown, CSV, JSON, code) read at most this much, then say so. */
export const TEXT_PREVIEW_MAX_BYTES = 1024 * 1024;
/** Images larger than this are not fetched at all: Download instead. */
export const IMAGE_PREVIEW_MAX_BYTES = 10 * 1024 * 1024;
/** PDFs larger than this are not fetched (KOBE-801): the viewer holds the whole file in memory. */
export const PDF_PREVIEW_MAX_BYTES = 25 * 1024 * 1024;
/** The server's frame cap (`WORKSPACE_FRAME_MAX_BYTES`): larger HTML files are not framed. */
export const HTML_FRAME_MAX_BYTES = 1024 * 1024;

export function fileTabId(path: string): string {
  return `${FILE_TAB_PREFIX}${path}`;
}

/** The workspace path of a file tab; null for an artifact tab or a garbled (stored) id. */
export function filePathOfTab(id: string): string | null {
  if (!id.startsWith(FILE_TAB_PREFIX)) return null;
  const path = id.slice(FILE_TAB_PREFIX.length);
  if (path === "" || path.length > PATH_MAX || path.startsWith("/")) return null;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/u.test(path)) return null;
  return path.split("/").some((s) => s === "" || s === "." || s === "..") ? null : path;
}

/**
 * A tab id as part of a DOM id (no whitespace, for `aria-controls`): anything but letters, digits
 * and `-` becomes `_<hex>_`, so two different tabs never share one.
 */
export function tabDomId(id: string): string {
  return id.replace(/[^A-Za-z0-9-]/g, (c) => `_${(c.codePointAt(0) ?? 0).toString(16)}_`);
}

export function fileName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

export type FilePreview =
  | { readonly kind: "markdown" | "csv" | "tsv" | "json" | "text" | "html" | "pdf" | "none" }
  | { readonly kind: "code"; readonly language: string }
  | { readonly kind: "image" | "svg"; readonly mime: string };

const CODE: Readonly<Record<string, string>> = {
  py: "python",
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  ts: "typescript",
  tsx: "tsx",
  jsx: "jsx",
  sh: "bash",
  bash: "bash",
  zsh: "bash",
  sql: "sql",
  css: "css",
  scss: "scss",
  yaml: "yaml",
  yml: "yaml",
  toml: "toml",
  xml: "xml",
  r: "r",
  rs: "rust",
  go: "go",
  java: "java",
  kt: "kotlin",
  c: "c",
  h: "c",
  cpp: "cpp",
  cs: "csharp",
  rb: "ruby",
  php: "php",
  swift: "swift",
  ipynb: "json",
};
const CODE_NAMES: Readonly<Record<string, string>> = {
  dockerfile: "dockerfile",
  makefile: "makefile",
};
const TEXT = new Set(["txt", "log", "ini", "cfg", "conf", "env", "gitignore", "rst", "tex"]);
const IMAGES: Readonly<Record<string, string>> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
};
const SIMPLE: Readonly<Record<string, FilePreview["kind"]>> = {
  md: "markdown",
  markdown: "markdown",
  csv: "csv",
  tsv: "tsv",
  json: "json",
  html: "html",
  htm: "html",
  pdf: "pdf",
};

/** How a file is shown, by its extension. Anything unknown is `none` (Download). */
export function previewOf(path: string): FilePreview {
  const name = fileName(path).toLowerCase();
  const named = CODE_NAMES[name];
  if (named) return { kind: "code", language: named };
  const dot = name.lastIndexOf(".");
  const ext = dot < 0 ? "" : name.slice(dot + 1);
  const simple = SIMPLE[ext];
  if (simple) return { kind: simple } as FilePreview;
  if (ext === "svg") return { kind: "svg", mime: "image/svg+xml" };
  const image = IMAGES[ext];
  if (image) return { kind: "image", mime: image };
  const language = CODE[ext];
  if (language) return { kind: "code", language };
  return { kind: TEXT.has(ext) ? "text" : "none" };
}

/** The preview cap of a kind of file, for the "too large" messages; null when it has no preview. */
export function previewLimit(
  preview: FilePreview,
): { readonly bytes: number; readonly what: string } | null {
  switch (preview.kind) {
    case "none":
      return null;
    case "image":
    case "svg":
      return { bytes: IMAGE_PREVIEW_MAX_BYTES, what: "Images" };
    case "html":
      return { bytes: HTML_FRAME_MAX_BYTES, what: "HTML files" };
    case "pdf":
      return { bytes: PDF_PREVIEW_MAX_BYTES, what: "PDFs" };
    default:
      return { bytes: TEXT_PREVIEW_MAX_BYTES, what: "Text files" };
  }
}

/**
 * A file over its kind's cap (KOBE-807): its size when known and the limit, worded the same for
 * every kind. The tab adds "Use Download to get it." and a Download button.
 */
export function tooLargeMessage(preview: FilePreview, size: number | null): string {
  const limit = previewLimit(preview);
  const head = `This file is too large to preview${size === null ? "" : ` (${formatBytes(size)})`}.`;
  return limit ? `${head} ${limit.what} over ${formatBytes(limit.bytes)} are not previewed.` : head;
}

/** A text file cut at the text cap (it opens read-only). */
export function cutTextMessage(size: number | null): string {
  const cap = formatBytes(TEXT_PREVIEW_MAX_BYTES);
  return `Showing the first ${cap}${size === null ? "" : ` of ${formatBytes(size)}`}. Text files over ${cap} open cut and read-only.`;
}

/** The two ways a text file shows (`components/files/text-modes.tsx`). */
export type TextViewMode = "rendered" | "raw";

/**
 * The mode a file opens in (KOBE-802), decided here for every kind: Python opens Raw, in the code
 * editor, ready to edit; everything else opens Rendered. Read-only cases (a project reader, a
 * file over the size cap) open the same way and show their reason in the editor. PDFs and images
 * are never text previews (`isTextPreview`), so they open in their viewers with no mode at all.
 */
export function defaultModeOf(path: string): TextViewMode {
  const preview = previewOf(path);
  return preview.kind === "code" && preview.language === "python" ? "raw" : "rendered";
}

/**
 * Bytes as UTF-8 text, or null when they are not text (invalid UTF-8 or a NUL byte). A preview
 * cut at the cap may end inside a character: that tail is dropped, not an error.
 */
export function decodePreviewText(bytes: Uint8Array, truncated: boolean): string | null {
  if (bytes.includes(0)) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes, { stream: truncated });
  } catch {
    return null;
  }
}

/** An image as a `data:` URL (the page CSP's `img-src` is `'self' data:`; `<img>` never runs SVG script). */
export function imageDataUrl(bytes: Uint8Array, mime: string): string {
  let binary = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return `data:${mime};base64,${btoa(binary)}`;
}

/** The document an HTML file's iframe loads (the server's frame route; never `srcdoc`). */
export function workspaceFrameUrl(path: string, teamId: string): string {
  return `/v1/workspace/frame?${new URLSearchParams({ path, team: teamId }).toString()}`;
}

/**
 * A version of one of the member's HTML files (KOBE-877, html-iteration HI6/HI9): served by the
 * server as the workspace frame, the caller's own versions only (never `srcdoc`).
 */
export function versionFrameUrl(versionId: string, teamId: string): string {
  return `/v1/workspace/version-frame?${new URLSearchParams({ version: versionId, team: teamId }).toString()}`;
}

/**
 * The document of a proposed edit to an HTML file (KOBE-873, html-iteration HI8): the proposed
 * page, or with `base` the version the proposal was based on. The server serves only the
 * caller's own proposal, as the workspace frame (never `srcdoc`).
 */
export function proposalFrameUrl(
  proposal: { readonly id: string; readonly threadId: string },
  teamId: string,
  version: "proposed" | "base" = "proposed",
): string {
  const query = new URLSearchParams({
    proposal: proposal.id,
    thread: proposal.threadId,
    team: teamId,
  });
  if (version === "base") query.set("version", "base");
  return `/v1/workspace/proposal-frame?${query.toString()}`;
}

/** What the proposal frame needs to find a proposal; undefined for one recorded without them. */
export function proposalRef(p: {
  readonly proposalId?: string | undefined;
  readonly threadId?: string | undefined;
}): { readonly id: string; readonly threadId: string } | undefined {
  return p.proposalId === undefined || p.threadId === undefined
    ? undefined
    : { id: p.proposalId, threadId: p.threadId };
}

/** Proposals to these files are reviewed in New version, Diffs and Old version tabs (HI8). */
export function hasVersionTabs(path: string): boolean {
  const kind = previewOf(path).kind;
  return kind === "html" || kind === "markdown";
}
