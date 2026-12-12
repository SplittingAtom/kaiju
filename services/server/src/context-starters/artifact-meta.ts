import { CONTEXT_STARTER_NAME_SHOWN_MAX } from "@kaiju/protocol";

/**
 * What the context-aware starters know of one attachment (KOBE-1001, spec smart-starters 7.3):
 * metadata only. A name here is untrusted (a file name, a table reference): it is screened before
 * it goes into a chip ({@link shownName}, {@link promptName}) or a prompt's data block.
 */
export type FileCategory = "tabular" | "document" | "image" | "code" | "other";

export interface ColumnMeta {
  readonly name: string;
  readonly type: string;
}

export type ArtifactMeta =
  | {
      readonly kind: "file";
      readonly name: string;
      readonly category: FileCategory;
      readonly sizeBytes: number;
      readonly mimeType: string;
    }
  | {
      readonly kind: "table" | "view" | "item";
      readonly name: string;
      /** Known only after the picker's describe call (model stage). */
      readonly columns?: readonly ColumnMeta[];
      readonly rowCount?: number;
      readonly connectorName: string;
    };

const EXTENSIONS: Readonly<Record<string, FileCategory>> = {
  csv: "tabular",
  tsv: "tabular",
  xlsx: "tabular",
  xls: "tabular",
  pdf: "document",
  docx: "document",
  txt: "document",
  md: "document",
  png: "image",
  jpg: "image",
  jpeg: "image",
  gif: "image",
  webp: "image",
  bmp: "image",
  svg: "image",
  py: "code",
  js: "code",
  mjs: "code",
  cjs: "code",
  ts: "code",
  tsx: "code",
  jsx: "code",
  java: "code",
  go: "code",
  rs: "code",
  rb: "code",
  c: "code",
  h: "code",
  cpp: "code",
  hpp: "code",
  cs: "code",
  sh: "code",
  sql: "code",
  kt: "code",
  swift: "code",
  php: "code",
  scala: "code",
  r: "code",
  ipynb: "code",
};

/** The extension of a file name, lower case, or "" without one. */
export function extensionOf(name: string): string {
  const base = name.slice(name.lastIndexOf("/") + 1);
  const dot = base.lastIndexOf(".");
  return dot <= 0 ? "" : base.slice(dot + 1).toLowerCase();
}

export function categoryOf(name: string): FileCategory {
  return EXTENSIONS[extensionOf(name)] ?? "other";
}

/** Extensions whose first bytes are text worth sampling (CS-2: the first ~2 KB). */
const TEXT_EXTENSIONS = new Set([
  "csv",
  "tsv",
  "txt",
  "md",
  "json",
  "yaml",
  "yml",
  "xml",
  "html",
  "log",
  "toml",
  "ini",
]);

/** Whether a file is text the model stage may sample (binaries, PDFs, images: metadata only). */
export function isTextSample(name: string, mimeType: string): boolean {
  const ext = extensionOf(name);
  if (TEXT_EXTENSIONS.has(ext) || EXTENSIONS[ext] === "code") return ext !== "ipynb";
  return mimeType.startsWith("text/");
}

/**
 * Invisible, format, separator and other characters a name may not carry into a chip or a prompt:
 * the class `mentionPathIssue` refuses (protocol mentions.ts), plus backticks, `$` and `;`, so a
 * name inside a code span can never close it.
 */
const UNSAFE_NAME = /[\p{C}\p{Default_Ignorable_Code_Point}\p{Zl}\p{Zp}`$;<>]/gu;

/** A name with unsafe characters removed and spaces collapsed ("" when nothing is left). */
export function cleanName(name: string): string {
  return name.replace(UNSAFE_NAME, "").replace(/\s+/gu, " ").trim();
}

/** `text` cut to `max` UTF-16 units, ending in an ellipsis when cut, never splitting a character. */
export function clipText(text: string, max: number): string {
  if (text.length <= max) return text;
  let out = "";
  for (const ch of text) {
    if (out.length + ch.length > max - 1) break;
    out += ch;
  }
  return `${out}…`;
}

/** A name as a chip shows it: plain text, screened, at most 40 characters. */
export function shownName(name: string): string {
  return clipText(cleanName(name) || "file", CONTEXT_STARTER_NAME_SHOWN_MAX);
}

/** A name as a chip's composer text holds it: screened, inside backticks. */
export function promptName(name: string): string {
  return `\`${clipText(cleanName(name) || "file", 200)}\``;
}

/** The last segment of a path or dotted reference (`sales.orders` → `orders`). */
export function lastSegment(ref: string): string {
  const parts = ref.split(/[/.]/u).filter((p) => p !== "");
  return parts.at(-1) ?? ref;
}
