import assert from "node:assert/strict";
import { test } from "node:test";
import {
  noteOrderProblems,
  parseNameStatus,
  releaseNoteProblem,
  ticketOf,
  ticketInSubjects,
} from "./check-release-note.mjs";

// KOBE-1000: a guide change needs a release note or a `release-note: none` line in the ticket's
// own ledger; a new note sorts after every note on main.
const files = {
  "docs/ledger/KOBE-1.md": "# KOBE-1\n\nrelease-note: none (typo fix)\n",
  "docs/ledger/KOBE-2.md": "# KOBE-2\n\nrelease-note: none\n",
};
const read = (f) => files[f] ?? null;
const ch = (status, path, from) => (from ? { status, path, from } : { status, path });

test("parses git's name-status, renames as their new path", () => {
  assert.deepEqual(
    parseNameStatus("M\tdocs/guide/a.md\nR100\tdocs/guide/b.md\tdocs/guide/c.md\n"),
    [ch("M", "docs/guide/a.md"), ch("R100", "docs/guide/c.md", "docs/guide/b.md")],
  );
});

test("the ticket from the branch or the merge queue's subject", () => {
  assert.equal(ticketOf("kobe-1000-whats-new"), "1000");
  assert.equal(
    ticketOf("", "Merge pull request #924 from SplittingAtom/kobe-1000-whats-new"),
    "1000",
  );
  assert.equal(ticketOf("main", "fix: something"), null);
});

test("no guide change, or only pure renames and deletions: fine", () => {
  assert.equal(releaseNoteProblem([ch("M", "apps/web/a.ts")], read, null), null);
  assert.equal(
    releaseNoteProblem(
      [ch("D", "docs/guide/old.md"), ch("R100", "docs/guide/new.md", "docs/guide/moved.md")],
      read,
      null,
    ),
    null,
  );
});

test("a guide change with a release note: fine", () => {
  assert.equal(
    releaseNoteProblem(
      [ch("M", "docs/guide/memory.md"), ch("A", "docs/release-notes/2026-12-11-1900-x.yaml")],
      read,
      "7",
    ),
    null,
  );
});

test("release-note: none counts only in the branch's own ticket ledger", () => {
  const changes = [ch("M", "docs/guide/memory.md"), ch("M", "docs/ledger/KOBE-1.md")];
  assert.equal(releaseNoteProblem(changes, read, "1"), null);
  assert.match(releaseNoteProblem(changes, read, "2"), /docs\/ledger\/KOBE-2\.md/);
  assert.match(releaseNoteProblem(changes, read, null), /adds no release note/);
});

test("a guide change alone, an edited rename, or only the notes README: fails", () => {
  assert.match(releaseNoteProblem([ch("M", "docs/guide/memory.md")], read, "1"), /memory\.md/);
  assert.match(
    releaseNoteProblem([ch("R087", "docs/guide/new.md", "docs/guide/old.md")], read, "1"),
    /new\.md/,
  );
  assert.match(
    releaseNoteProblem(
      [ch("M", "docs/guide/memory.md"), ch("M", "docs/release-notes/README.md")],
      read,
      "1",
    ),
    /adds no release note/,
  );
});

test("a new note sorts after the newest note on main", () => {
  const main = new Set(["2026-12-11-2100-ha-postgres", "2026-12-11-2100-whats-new-dialog"]);
  assert.deepEqual(
    noteOrderProblems([ch("A", "docs/release-notes/2026-12-12-0900-later.yaml")], main),
    [],
  );
  const late = noteOrderProblems([ch("A", "docs/release-notes/2026-12-11-1800-late.yaml")], main);
  assert.equal(late.length, 1);
  assert.match(late[0], /sorts before 2026-12-11-2100-whats-new-dialog\.yaml/);
  // Editing a note already on main, or main without notes: fine.
  assert.deepEqual(
    noteOrderProblems([ch("M", "docs/release-notes/2026-12-11-2100-ha-postgres.yaml")], main),
    [],
  );
  assert.deepEqual(
    noteOrderProblems([ch("A", "docs/release-notes/2000-01-01-x.yaml")], new Set()),
    [],
  );
});

test("the merge queue falls back to the ticket the branch's commit subjects name", () => {
  assert.equal(
    ticketInSubjects(
      "docs: release-note marker in the KOBE-1003 ledger\ndocs: starters guide (KOBE-1003)\nMerge origin/main",
    ),
    "1003",
  );
  assert.equal(ticketInSubjects("chore: tidy\nMerge origin/main"), null);
});
