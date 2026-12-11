import assert from "node:assert/strict";
import { test } from "node:test";
import { releaseNoteProblem } from "./check-release-note.mjs";

// KOBE-1000: a guide change needs a release note or a `release-note: none` ledger line.
const files = { "docs/ledger/KOBE-1.md": "# KOBE-1\n\nrelease-note: none (typo fix)\n" };
const read = (f) => files[f] ?? null;

test("no guide change: fine", () => {
  assert.equal(releaseNoteProblem(["apps/web/a.ts"], read), null);
});

test("a guide change with a release note: fine", () => {
  assert.equal(
    releaseNoteProblem(["docs/guide/memory.md", "docs/release-notes/2026-12-11-x.yaml"], read),
    null,
  );
});

test("a guide change with a ledger saying release-note: none: fine", () => {
  assert.equal(releaseNoteProblem(["docs/guide/memory.md", "docs/ledger/KOBE-1.md"], read), null);
});

test("a guide change alone, or with only the notes README: fails", () => {
  assert.match(releaseNoteProblem(["docs/guide/memory.md"], read), /adds no release note/);
  assert.match(
    releaseNoteProblem(["docs/guide/memory.md", "docs/release-notes/README.md"], read),
    /docs\/guide\/memory\.md/,
  );
  assert.match(
    releaseNoteProblem(["docs/guide/a.md", "docs/ledger/KOBE-2.md"], () => "release-note: yes"),
    /adds no release note/,
  );
});
