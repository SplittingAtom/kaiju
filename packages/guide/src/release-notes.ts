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
 * A note's `id` is its file name without `.yaml`; notes sort by id, so by date and time and then
 * by slug. A member's `last_seen_release_member` and `last_seen_release_admin` (ui preferences)
 * are the newest member and admin note ids they have seen; a note is new to them when its id
 * sorts after the one for its audience. So a note added later must sort after every note already
 * on main: `scripts/check-release-note.mjs` fails a branch whose new note does not (name it
 * `<YYYY-MM-DD>-<HHMM>-<slug>`, the UTC time it is written, and rename it if main moved past it).
 * A note may name the build it shipped in (`build: 121226-0`, WN-4); the selection never
 * depends on it.
 *
 * Notes are public product text (this repository is public, and every member's bundle carries
 * the admin notes too, though only admins are shown them): never an install's details or secrets.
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

/** What the notes may link to: each guide page's slug and section, and its Markdown (anchors). */
export interface GuidePageRef {
  readonly slug: string;
  readonly section: string;
  /** When given, a link's `#anchor` must be one of the page's h2–h4 headings. */
  readonly markdown?: string;
}

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const HEADING = /^ {0,3}(#{2,4})[ \t]+(.+?)[ \t]*#*[ \t]*$/;

/**
 * The anchors of a page's h2–h4 headings, numbered like the viewer's (`headings.ts`,
 * `search.ts` pageHeadings; a test keeps them in step). Self-contained for the generator.
 */
export function headingAnchors(markdown: string): Set<string> {
  const out = new Set<string>();
  const used = new Map<string, number>();
  let fence: string | null = null;
  for (const line of markdown.split("\n")) {
    const f = FENCE.exec(line);
    if (fence !== null) {
      if (f && f[1]?.[0] === fence[0] && (f[1]?.length ?? 0) >= fence.length) fence = null;
      continue;
    }
    if (f) {
      fence = f[1] ?? "```";
      continue;
    }
    const m = HEADING.exec(line);
    if (!m) continue;
    const text = (m[2] ?? "")
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/[*_`]/g, "")
      .trim();
    const base =
      text
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s-]/gu, "")
        .replace(/\s+/g, "-") || "section";
    const n = used.get(base) ?? 0;
    used.set(base, n + 1);
    out.add(n === 0 ? base : `${base}-${n}`);
  }
  return out;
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
  pages: ReadonlyMap<string, GuidePageRef>,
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
  const target = pages.get(slug);
  if (target === undefined) {
    problems.push(`${where}: guide links to docs/guide/${page}, which does not exist`);
    return null;
  }
  const section = target.section;
  if (anchor && target.markdown !== undefined && !headingAnchors(target.markdown).has(anchor)) {
    problems.push(`${where}: docs/guide/${page} has no heading #${anchor}`);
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
  const pages = new Map(guidePages.map((p) => [p.slug, p]));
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

/**
 * The most note ids a member's seen list holds (KOBE-1010); the protocol's
 * `SEEN_RELEASE_NOTES_MAX` is the same number (it bounds the stored preference).
 */
export const SEEN_NOTES_MAX = 24;

/**
 * Notes dated this many days or more before the newest note may fold into an audience's mark once
 * they and every older note were seen (KOBE-1010): it keeps the seen list short, and a note that
 * waits this long to merge after being written is not expected.
 */
export const SEEN_NOTES_COMPACT_DAYS = 14;

export interface WhatsNewState {
  /**
   * `last_seen_release_member`: every member note at or before it counts as seen (since KOBE-1010
   * a mark, no longer the newest shown); absent: never stored.
   */
  readonly lastSeenMember: string | undefined;
  /** `last_seen_release_admin`: the same for admin notes. */
  readonly lastSeenAdmin: string | undefined;
  /** `seen_release_notes` (KOBE-1010, WN-4): the ids of notes after the marks already seen. */
  readonly seen?: readonly string[] | undefined;
  /** When the account was created (ISO 8601), if known. */
  readonly accountCreatedAt?: string | undefined;
  readonly admin: boolean;
}

const byIdDesc = (a: ReleaseNote, b: ReleaseNote) => (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
const AUDIENCES = ["member", "admin"] as const satisfies readonly ReleaseNoteAudience[];

/** One audience's new notes: after `mark` and not seen, or (no mark) the latest batch only. */
function newOf(
  notes: readonly ReleaseNote[],
  mark: string | undefined,
  seen: ReadonlySet<string>,
  created: string | undefined,
): ReleaseNote[] {
  const unseen = notes.filter((n) => !seen.has(n.id));
  if (mark !== undefined) return unseen.filter((n) => n.id > mark);
  if (created === undefined || !/^\d{4}-\d{2}-\d{2}$/.test(created)) return [];
  const latest = notes.reduce((max, n) => (n.date > max ? n.date : max), "");
  return unseen.filter((n) => n.date === latest && n.date > created);
}

/**
 * The notes new to a member, newest first (WN-2, WN-4), per audience (admins also get admin
 * notes): every note of that audience after its mark that is not in the seen list, whatever its
 * date. No mark for an audience (an account from before the dialog, a member just made admin):
 * only the latest batch (the notes of the newest date), and only if it is dated after the
 * account's creation day, so a brand-new account sees nothing until the next build; without a
 * creation date, none.
 */
export function notesSince(notes: readonly ReleaseNote[], state: WhatsNewState): ReleaseNote[] {
  const created = state.accountCreatedAt?.slice(0, 10);
  const seen = new Set(state.seen ?? []);
  const member = notes.filter((n) => n.audience === "member");
  const admin = state.admin ? notes.filter((n) => n.audience === "admin") : [];
  return [
    ...newOf(member, state.lastSeenMember, seen, created),
    ...newOf(admin, state.lastSeenAdmin, seen, created),
  ].sort(byIdDesc);
}

export interface SeenState {
  readonly member: string | undefined;
  readonly admin: string | undefined;
  readonly seen: readonly string[];
}

export interface SeenChange {
  member?: string;
  admin?: string;
  /** The whole new seen list (sorted), when it changed. */
  seen?: string[];
}

/** `date` (YYYY-MM-DD) less `days`, as YYYY-MM-DD. */
function daysBefore(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10);
}

/** The first mark of an audience shown notes for the first time: what it was not shown before. */
function firstMark(audienceNotes: readonly ReleaseNote[], shown: ReadonlySet<string>) {
  const shownIds = audienceNotes.filter((n) => shown.has(n.id)).map((n) => n.id);
  if (shownIds.length === 0) return undefined;
  const oldestShown = shownIds.reduce((min, id) => (id < min ? id : min));
  const older = audienceNotes.filter((n) => !shown.has(n.id) && n.id < oldestShown);
  return newestNoteId(older) ?? oldestShown;
}

/**
 * What to store after the member saw `shown` (WN-4, KOBE-1010), given the notes in the bundle:
 * the ids shown join the seen list. An audience shown notes for the first time (no mark) gets a
 * mark covering the older notes it was not shown (the new-member cap). The list is bounded: only
 * ids of notes still in the bundle and after their audience's mark; a run of seen notes from the
 * oldest after a mark, dated {@link SEEN_NOTES_COMPACT_DAYS} or more before the newest note, folds
 * into the mark; past {@link SEEN_NOTES_MAX} ids the oldest seen run after a mark folds into it
 * whatever its date (never past an unseen note), then the oldest ids are forgotten. `fresh`
 * false (the dialog opened by hand with nothing new) never sets a first mark. Returns only what
 * changed (nothing when the shown notes were all seen already).
 */
export function seenAfter(
  shown: readonly ReleaseNote[],
  stored: SeenState,
  notes: readonly ReleaseNote[],
  fresh = true,
): SeenChange {
  const shownIds = new Set(shown.map((n) => n.id));
  const audienceOf = new Map(notes.map((n) => [n.id, n.audience]));
  const marks: Record<ReleaseNoteAudience, string | undefined> = {
    member: stored.member,
    admin: stored.admin,
  };
  const ofAudience = (a: ReleaseNoteAudience) =>
    notes.filter((n) => n.audience === a).sort((x, y) => (x.id < y.id ? -1 : 1));
  for (const a of AUDIENCES) {
    if (fresh && marks[a] === undefined) marks[a] = firstMark(ofAudience(a), shownIds);
  }
  const afterMark = (id: string) => {
    const a = audienceOf.get(id);
    const mark = a === undefined ? undefined : marks[a];
    return a !== undefined && (mark === undefined || id > mark);
  };
  const seen = new Set([...stored.seen, ...shownIds].filter(afterMark));
  const cutoff = daysBefore(
    notes.reduce((max, n) => (n.date > max ? n.date : max), "0000-01-01"),
    SEEN_NOTES_COMPACT_DAYS,
  );
  for (const a of AUDIENCES) {
    for (const n of ofAudience(a)) {
      if (marks[a] === undefined || n.id <= marks[a]) continue;
      if (!seen.has(n.id) || n.date > cutoff) break;
      marks[a] = n.id;
      seen.delete(n.id);
    }
  }
  // Over the bound: fold the oldest seen notes after each mark into it, never past an unseen one;
  // if still over, forget the oldest ids (a note shown again beats a note never shown).
  for (const a of AUDIENCES) {
    for (const n of ofAudience(a)) {
      if (seen.size <= SEEN_NOTES_MAX) break;
      if (marks[a] === undefined || n.id <= marks[a]) continue;
      if (!seen.has(n.id)) break;
      marks[a] = n.id;
      seen.delete(n.id);
    }
  }
  const list = [...seen].sort().slice(-SEEN_NOTES_MAX);
  const before = [...stored.seen].sort();
  const sameList = before.length === list.length && before.every((id, i) => id === list[i]);
  return {
    ...(marks.member !== stored.member && marks.member !== undefined
      ? { member: marks.member }
      : {}),
    ...(marks.admin !== stored.admin && marks.admin !== undefined ? { admin: marks.admin } : {}),
    ...(sameList ? {} : { seen: list }),
  };
}

/** The latest `limit` notes a member may see, newest first (the dialog opened by hand). */
export function latestNotes(
  notes: readonly ReleaseNote[],
  admin: boolean,
  limit: number,
): ReleaseNote[] {
  return notes
    .filter((n) => noteVisibleTo(n, admin))
    .sort(byIdDesc)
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
