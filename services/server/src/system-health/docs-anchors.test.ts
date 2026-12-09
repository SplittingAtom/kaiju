import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SYSTEM_CHECKS, SYSTEM_HEALTH_DOCS } from "./checks.js";

// KOBE-931 (SH-4 ac-4, spec §9): every check's Guide link lands on a heading of the guide page.

const PAGE = new URL("../../../../docs/guide/admin/system-health.md", import.meta.url);

/** The guide's heading ids (packages/guide/src/headings.ts, GitHub style). */
const slug = (text: string) =>
  text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .replace(/\s+/g, "-");

describe("System health guide anchors", () => {
  const ids = new Set(
    readFileSync(PAGE, "utf8")
      .split("\n")
      .filter((l) => /^#{2,4} /.test(l))
      .map((l) => slug(l.replace(/^#+ /, ""))),
  );

  it.each(SYSTEM_CHECKS.map((c) => [c.id, c.docs] as const))("%s → %s", (_id, docs) => {
    expect(docs.startsWith(`${SYSTEM_HEALTH_DOCS}#`)).toBe(true);
    expect(ids.has(docs.slice(docs.indexOf("#") + 1))).toBe(true);
  });
});
