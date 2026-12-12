import { describe, expect, it } from "vitest";
import {
  buildReleaseNotes,
  groupByArea,
  latestNotes,
  newestNoteId,
  notesSince,
  headingAnchors,
  ReleaseNotesBuildError,
  seenAfter,
  type ReleaseNote,
} from "./release-notes.js";
import { PAGES as PAGES_BUILT } from "./pages.js";
import { pageHeadings } from "./search.js";
import { RELEASE_NOTES } from "./whats-new.js";

/** KOBE-1000: release notes are checked at build time and selected per member. */
const PAGES = [
  { slug: "agents/skills", section: "Agents and skills" },
  { slug: "admin/system-health", section: "Site admin" },
];
const SECTIONS = ["Agents and skills", "Site admin", "Getting started"];
const NOTE = [
  "title: Test tab fixed",
  "summary: The Test tab works beside the chat.",
  "guide: agents/skills.md#the-skill-builder",
  "audience: member",
].join("\n");

const build = (files: Record<string, string>) =>
  buildReleaseNotes(
    Object.entries(files).map(([name, content]) => ({ name, content })),
    PAGES,
    SECTIONS,
  );

function problemsOf(files: Record<string, string>): readonly string[] {
  try {
    build(files);
  } catch (e) {
    if (e instanceof ReleaseNotesBuildError) return e.problems;
    throw e;
  }
  return [];
}

describe("buildReleaseNotes", () => {
  it("reads a note: id and date from the file name, link to the page, area from its section", () => {
    expect(build({ "2026-12-11-test-tab.yaml": NOTE })).toEqual([
      {
        id: "2026-12-11-test-tab",
        date: "2026-12-11",
        title: "Test tab fixed",
        summary: "The Test tab works beside the chat.",
        href: "/docs/agents/skills#the-skill-builder",
        audience: "member",
        area: "Agents and skills",
        icon: "sparkles",
      },
    ]);
  });

  it("sorts by id and keeps an explicit area and icon", () => {
    const notes = build({
      "2026-12-12-b.yaml": NOTE,
      "2026-12-11-z.yaml": `${NOTE}\narea: Getting started\nicon: zap`,
    });
    expect(notes.map((n) => n.id)).toEqual(["2026-12-11-z", "2026-12-12-b"]);
    expect(notes[0]).toMatchObject({ area: "Getting started", icon: "zap" });
  });

  it("keeps the build a note shipped in (WN-4) and refuses a malformed one", () => {
    expect(build({ "2026-12-12-a.yaml": `${NOTE}\nbuild: 121226-0` })[0]?.build).toBe("121226-0");
    expect(build({ "2026-12-12-a.yaml": NOTE })[0]).not.toHaveProperty("build");
    expect(problemsOf({ "2026-12-12-a.yaml": `${NOTE}\nbuild: v1.4.0` })).toEqual([
      "docs/release-notes/2026-12-12-a.yaml: build must be a build number like 121226-0 (MMDDYY-n)",
    ]);
  });

  it("fails on a malformed note, listing every problem", () => {
    const problems = problemsOf({
      "notes.yaml": NOTE,
      "2026-13-40-bad-date.yaml": NOTE,
      "2026-12-11-missing.yaml": "title: T\nguide: agents/skills.md\naudience: member",
      "2026-12-11-audience.yaml": NOTE.replace("audience: member", "audience: everyone"),
      "2026-12-11-gone.yaml": NOTE.replace("agents/skills.md", "agents/gone.md"),
      "2026-12-11-area.yaml": `${NOTE}\narea: Nowhere`,
      "2026-12-11-extra.yaml": `${NOTE}\ncolour: red`,
      "2026-12-11-icon.yaml": `${NOTE}\nicon: rocket`,
      "2026-12-11-yaml.yaml": "title: [unclosed",
    });
    const text = problems.join("\n");
    expect(text).toContain("docs/release-notes/notes.yaml: the file name must be");
    expect(text).toContain("2026-13-40-bad-date.yaml: 2026-13-40 is not a date");
    expect(text).toContain("2026-12-11-missing.yaml: summary is required");
    expect(text).toContain("2026-12-11-audience.yaml: audience must be one of: member, admin");
    expect(text).toContain("2026-12-11-gone.yaml: guide links to docs/guide/agents/gone.md");
    expect(text).toContain('2026-12-11-area.yaml: unknown area "Nowhere"');
    expect(text).toContain("2026-12-11-extra.yaml");
    expect(text).toContain("2026-12-11-icon.yaml: icon must be one of");
    expect(text).toContain("2026-12-11-yaml.yaml: not valid YAML");
    expect(problems).toHaveLength(9);
  });

  it("refuses a summary over one line or too long", () => {
    expect(
      problemsOf({ "2026-12-11-a.yaml": `${NOTE}`.replace(/summary: .*/, "summary: |\n  a\n  b") }),
    ).toEqual(["docs/release-notes/2026-12-11-a.yaml: summary must be one line"]);
    expect(
      problemsOf({
        "2026-12-11-a.yaml": NOTE.replace(/summary: .*/, `summary: ${"x".repeat(241)}`),
      }),
    ).toHaveLength(1);
  });
});

const note = (id: string, audience: "member" | "admin", area = "A"): ReleaseNote => ({
  id,
  date: id.slice(0, 10),
  title: id,
  summary: "s",
  href: "/docs/x",
  audience,
  area,
  icon: "sparkles",
});

const OLD = note("2026-12-01-old", "member");
const ADMIN_05 = note("2026-12-05-admin", "admin", "B");
const NEW = note("2026-12-11-new", "member");
const NOTES = [OLD, ADMIN_05, NEW, note("2026-12-11-zz-admin", "admin", "B")];

const seen = (member: string | undefined, admin: string | undefined = member) => ({
  lastSeenMember: member,
  lastSeenAdmin: admin,
});

describe("notesSince", () => {
  it("members get member notes newer than their last seen, newest first", () => {
    expect(notesSince(NOTES, { ...seen("2026-12-01-old"), admin: false }).map((n) => n.id)).toEqual(
      ["2026-12-11-new"],
    );
  });

  it("admins also get admin notes, each audience against its own last seen", () => {
    expect(notesSince(NOTES, { ...seen("2026-12-01-old"), admin: true }).map((n) => n.id)).toEqual([
      "2026-12-11-zz-admin",
      "2026-12-11-new",
      "2026-12-05-admin",
    ]);
    // A member note seen after the admin notes does not hide them (review MEDIUM-1).
    expect(
      notesSince(NOTES, { ...seen("2026-12-11-new", "2026-12-01-x"), admin: true }).map(
        (n) => n.id,
      ),
    ).toEqual(["2026-12-11-zz-admin", "2026-12-05-admin"]);
  });

  it("never depends on the build a note names", () => {
    const withBuild = NOTES.map((n) => ({ ...n, build: "010101-0" }));
    expect(
      notesSince(withBuild, { ...seen("2026-12-01-old"), admin: false }).map((n) => n.id),
    ).toEqual(["2026-12-11-new"]);
  });

  it("nothing once the newest notes were seen", () => {
    expect(
      notesSince(NOTES, { ...seen("2026-12-11-new", "2026-12-11-zz-admin"), admin: true }),
    ).toEqual([]);
  });

  it("never stored: only the latest batch, after the account's creation day", () => {
    const since = (accountCreatedAt: string | undefined, admin = false) =>
      notesSince(NOTES, { ...seen(undefined), accountCreatedAt, admin }).map((n) => n.id);
    expect(since("2026-11-04T09:00:00.000Z")).toEqual(["2026-12-11-new"]);
    expect(since("2026-11-04T09:00:00.000Z", true)).toEqual([
      "2026-12-11-zz-admin",
      "2026-12-11-new",
    ]);
    expect(since("2026-12-11T09:00:00.000Z")).toEqual([]);
    expect(since(undefined)).toEqual([]);
    expect(since("not a date")).toEqual([]);
  });

  it("a member made admin later gets only the latest admin batch", () => {
    expect(
      notesSince(NOTES, {
        ...seen("2026-12-11-new", undefined),
        accountCreatedAt: "2026-01-01T00:00:00Z",
        admin: true,
      }).map((n) => n.id),
    ).toEqual(["2026-12-11-zz-admin"]);
  });
});

describe("seenAfter", () => {
  it("stores per audience the newest shown, never going back", () => {
    expect(seenAfter([NEW, ADMIN_05], { member: undefined, admin: undefined })).toEqual({
      member: "2026-12-11-new",
      admin: "2026-12-05-admin",
    });
    expect(seenAfter([NEW], { member: "2026-12-11-new", admin: undefined })).toEqual({});
    expect(seenAfter([OLD], { member: "2026-12-11-new", admin: undefined })).toEqual({});
  });

  it("stores nothing for an audience none of whose notes were shown", () => {
    expect(seenAfter([NEW], { member: undefined, admin: undefined })).toEqual({
      member: "2026-12-11-new",
    });
  });
});

describe("selection helpers", () => {
  it("newestNoteId", () => {
    expect(newestNoteId(NOTES)).toBe("2026-12-11-zz-admin");
    expect(newestNoteId([])).toBeNull();
  });

  it("latestNotes keeps the audience and the limit", () => {
    expect(latestNotes(NOTES, false, 1).map((n) => n.id)).toEqual(["2026-12-11-new"]);
  });

  it("groupByArea: the group with the newest note first", () => {
    const groups = groupByArea(notesSince(NOTES, { ...seen("2026-11-01-x"), admin: true }));
    expect(groups.map((g) => [g.area, g.notes.map((n) => n.id)])).toEqual([
      ["B", ["2026-12-11-zz-admin", "2026-12-05-admin"]],
      ["A", ["2026-12-11-new", "2026-12-01-old"]],
    ]);
  });
});

describe("heading anchors", () => {
  it("match the viewer's ids for every guide page", () => {
    for (const page of PAGES_BUILT) {
      expect([...headingAnchors(page.markdown)], page.slug).toEqual(
        pageHeadings(page).map((h) => h.id),
      );
    }
  });

  it("fail a note whose anchor is not a heading of its page", () => {
    const pages = [
      {
        ...{ slug: "agents/skills", section: "Agents and skills" },
        markdown: "## The skill builder\n\nText.\n",
      },
    ];
    const run = (guide: string) => {
      try {
        buildReleaseNotes(
          [{ name: "2026-12-11-a.yaml", content: NOTE.replace(/guide: .*/, `guide: ${guide}`) }],
          pages,
          SECTIONS,
        );
        return [];
      } catch (e) {
        return (e as ReleaseNotesBuildError).problems;
      }
    };
    expect(run("agents/skills.md#the-skill-builder")).toEqual([]);
    expect(run("agents/skills.md#gone")).toEqual([
      "docs/release-notes/2026-12-11-a.yaml: docs/guide/agents/skills.md has no heading #gone",
    ]);
  });
});

describe("the repository's notes (docs/release-notes)", () => {
  it("are built into the package", () => {
    expect(RELEASE_NOTES.length).toBeGreaterThan(0);
    expect(RELEASE_NOTES.some((n) => n.id === "2026-12-11-2100-whats-new-dialog")).toBe(true);
  });
});
