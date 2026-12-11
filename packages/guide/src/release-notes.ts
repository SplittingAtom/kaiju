import { parse as parseYaml } from "yaml";
import { z } from "zod";

/**
 * Release notes (KOBE-1000, WN-1): one short plain-language note per user-visible change, in
 * `docs/release-notes/<YYYY-MM-DD>-<slug>.yaml` (the date is the merge date). The guide's build
 * (`scripts/generate-guide.mjs`) checks them and writes them into the package as
 * `src/generated/release-notes.ts`, so the web's What's new dialog carries them in its bundle and
 * reads nothing at runtime.
 *
 * Self-contained on purpose (only `yaml` and `zod`, like `loader.ts`): Node runs this file
 * directly from the generator.
 *
 * A note's `id` is its file name without `.yaml`; notes sort by id, so by date and then by slug.
 * A member's `last_seen_release` (ui preferences) is the newest id they have seen; a note is new
 * to them when its id sorts after it. Two builds on one day: give the later build's notes slugs
 * that sort after the earlier ones' (or the next day's date). A note may name the build it shipped
 * in (`build: 121226-0`, WN-4); the selection never depends on it.
 */

export const RELEASE_NOTE_AUDIENCES = ["member", "admin"] as const;
export type ReleaseNoteAudience = (typeof RELEASE_NOTE_AUDIENCES)[number];

/** The icons a note may name; the web maps each to its lucide icon. */
export const RELEASE_NOTE_ICONS = [
  "sparkles",
  "zap",
  "shield",
  "database",
  "wrench",
  "message",
  "bot",
  "wand",
  "plug",
  "brain",
  "folder",
  "settings",
  "bell",
  "activity",
] as const;
export type ReleaseNoteIcon = (typeof RELEASE_NOTE_ICONS)[number];

/** A build number (WN-4): month, day, two-digit year, then that day's count from 0. */
export const BUILD_NUMBER = /^\d{6}-\d{1,3}$/;

/** `2026-12-11-whats-new`: the merge date, then a lowercase slug. */
export const RELEASE_NOTE_ID = /^(\d{4}-\d{2}-\d{2})-([a-z0-9][a-z0-9-]{0,79})$/;

export interface ReleaseNote {
  /** The file name without `.yaml`, e.g. `2026-12-11-whats-new`. */
  readonly id: string;
  /** The merge date, `YYYY-MM-DD` (the id's prefix). */
  readonly date: string;
  readonly title: string;
  /** One line. */
  readonly summary: string;
  /** The guide page it links to, `/docs/<slug>` with an optional `#anchor`. */
  readonly href: string;
  readonly audience: ReleaseNoteAudience;
  /** The guide section it is grouped under: its own `area`, else its page's section. */
  readonly area: string;
  readonly icon: ReleaseNoteIcon;
  /** The build it shipped in, `MMDDYY-n` (WN-4), when the note names one. */
  readonly build?: string;
}

export interface ReleaseNoteFile {
  /** The file name, e.g. `2026-12-11-whats-new.yaml`. */
  readonly name: string;
  readonly content: string;
}

/** What the notes may link to: each guide page's slug and section. */
export interface GuidePageRef {
  readonly slug: string;
  readonly section: string;
}

export class ReleaseNotesBuildError extends Error {
  readonly problems: readonly string[];
  constructor(problems: readonly string[]) {
    super(
      `The release notes (docs/release-notes) have ${problems.length} problem(s):\n- ${problems.join("\n- ")}`,
    );
    this.name = "ReleaseNotesBuildError";
    this.problems = problems;
  }
}

const oneLine = (field: string, max: number) =>
  z
    .string({ error: `${field} must be text` })
    .trim()
    .min(1, `${field} must not be empty`)
    .max(max, `${field} must be at most ${max} characters`)
    .refine((s) => !/[\r\n]/.test(s), `${field} must be one line`);

const noteSchema = z.strictObject({
  title: oneLine("title", 80),
  summary: oneLine("summary", 240),
  /** A guide page relative to docs/guide, e.g. `agents/skills.md#build-a-skill`. */
  guide: z
    .string({ error: "guide must be a docs/guide page, e.g. agents/skills.md#anchor" })
    .regex(/^[a-z0-9][a-z0-9/-]*\.md(#[a-z0-9-]+)?$/, "guide must be like agents/skills.md#anchor"),
  audience: z.enum(RELEASE_NOTE_AUDIENCES, {
    error: `audience must be one of: ${RELEASE_NOTE_AUDIENCES.join(", ")}`,
  }),
  area: z.string().trim().min(1).optional(),
  icon: z
    .enum(RELEASE_NOTE_ICONS, { error: `icon must be one of: ${RELEASE_NOTE_ICONS.join(", ")}` })
    .optional(),
  build: z
    .string({ error: "build must be a build number like 121226-0" })
    .regex(BUILD_NUMBER, "build must be a build number like 121226-0 (MMDDYY-n)")
    .optional(),
});

function isValidDate(date: string): boolean {
  const time = Date.parse(`${date}T00:00:00Z`);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === date;
}

function parseNote(
  file: ReleaseNoteFile,
  pages: ReadonlyMap<string, string>,
  sections: ReadonlySet<string>,
  problems: string[],
): ReleaseNote | null {
  const where = `docs/release-notes/${file.name}`;
  const stem = file.name.endsWith(".yaml") ? file.name.slice(0, -".yaml".length) : null;
  const match = stem === null ? null : RELEASE_NOTE_ID.exec(stem);
  if (stem === null || !match) {
    problems.push(`${where}: the file name must be <YYYY-MM-DD>-<slug>.yaml (lowercase slug)`);
    return null;
  }
  const date = match[1] ?? "";
  if (!isValidDate(date)) {
    problems.push(`${where}: ${date} is not a date`);
    return null;
  }
  let data: unknown;
  try {
    data = parseYaml(file.content);
  } catch (e) {
    problems.push(`${where}: not valid YAML: ${(e as Error).message.split("\n")[0]}`);
    return null;
  }
  const parsed = noteSchema.safeParse(data ?? {});
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const key = issue.path.join(".");
      const missing = issue.code === "invalid_type" && issue.input === undefined;
      problems.push(`${where}: ${missing ? `${key} is required` : issue.message}`);
    }
    return null;
  }
  const note = parsed.data;
  const [page = "", anchor] = note.guide.split("#");
  const slug = page.slice(0, -".md".length);
  const section = pages.get(slug);
  if (section === undefined) {
    problems.push(`${where}: guide links to docs/guide/${page}, which does not exist`);
    return null;
  }
  if (note.area !== undefined && !sections.has(note.area)) {
    problems.push(`${where}: unknown area ${JSON.stringify(note.area)} (a guide section)`);
    return null;
  }
  return {
    id: stem,
    date,
    title: note.title,
    summary: note.summary,
    href: `/docs/${slug}${anchor ? `#${anchor}` : ""}`,
    audience: note.audience,
    area: note.area ?? section,
    icon: note.icon ?? "sparkles",
    ...(note.build === undefined ? {} : { build: note.build }),
  };
}

/**
 * Every note, sorted by id (oldest first); throws ReleaseNotesBuildError listing all problems.
 * `sections` are the guide's sections (an `area` must be one of them).
 */
export function buildReleaseNotes(
  files: readonly ReleaseNoteFile[],
  guidePages: readonly GuidePageRef[],
  sections: readonly string[],
): ReleaseNote[] {
  const problems: string[] = [];
  const pages = new Map(guidePages.map((p) => [p.slug, p.section]));
  const sectionSet = new Set(sections);
  const notes = files.flatMap((f) => parseNote(f, pages, sectionSet, problems) ?? []);
  if (problems.length > 0) throw new ReleaseNotesBuildError(problems);
  return notes.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** Whether `audience` sees a note: admins see member and admin notes, members member notes. */
export function noteVisibleTo(note: ReleaseNote, admin: boolean): boolean {
  return note.audience === "member" || admin;
}

/** The newest note's id, or null when there are none. */
export function newestNoteId(notes: readonly ReleaseNote[]): string | null {
  return notes.reduce<string | null>((max, n) => (max === null || n.id > max ? n.id : max), null);
}

export interface WhatsNewState {
  /** What `last_seen_release` the member has: an id, or absent (never stored). */
  readonly lastSeen: string | undefined;
  /** When the account was created (ISO 8601), if known: its notes start after that day. */
  readonly accountCreatedAt?: string | undefined;
  readonly admin: boolean;
}

/**
 * The notes new to a member, newest first (WN-2). Stored `lastSeen`: the notes whose id sorts
 * after it. Never stored: the notes dated after the account's creation day (a member who had
 * an account before the dialog existed sees this build's notes once; a brand-new account sees
 * nothing until the next build); without a creation date, none.
 */
export function notesSince(notes: readonly ReleaseNote[], state: WhatsNewState): ReleaseNote[] {
  const created = state.accountCreatedAt?.slice(0, 10);
  const isNew = (n: ReleaseNote) =>
    state.lastSeen !== undefined
      ? n.id > state.lastSeen
      : created !== undefined && /^\d{4}-\d{2}-\d{2}$/.test(created) && n.date > created;
  return notes
    .filter((n) => noteVisibleTo(n, state.admin) && isNew(n))
    .sort((a, b) => (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
}

/** The latest `limit` notes a member may see, newest first (the dialog opened by hand). */
export function latestNotes(
  notes: readonly ReleaseNote[],
  admin: boolean,
  limit: number,
): ReleaseNote[] {
  return notes
    .filter((n) => noteVisibleTo(n, admin))
    .sort((a, b) => (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
    .slice(0, limit);
}

export interface ReleaseNoteGroup {
  readonly area: string;
  readonly notes: readonly ReleaseNote[];
}

/** Groups notes (given newest first) by area, the group with the newest note first. */
export function groupByArea(notes: readonly ReleaseNote[]): ReleaseNoteGroup[] {
  const groups = new Map<string, ReleaseNote[]>();
  for (const n of notes) groups.set(n.area, [...(groups.get(n.area) ?? []), n]);
  return [...groups].map(([area, list]) => ({ area, notes: list }));
}
