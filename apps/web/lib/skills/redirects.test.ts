import { describe, expect, it } from "vitest";
// Next.js matches redirect sources with its bundled path-to-regexp (untyped compiled copy).
// @ts-expect-error -- next/dist/compiled/path-to-regexp ships no type declarations.
import { pathToRegexp as compile } from "next/dist/compiled/path-to-regexp";

const pathToRegexp = compile as (source: string) => RegExp;
import { skillEditorRedirects } from "./redirects";

const matches = (path: string) =>
  skillEditorRedirects().filter((r) => pathToRegexp(r.source).test(path));

describe("skill editor redirects", () => {
  it("send an old one-segment skill editor link to the Mine tab", () => {
    expect(matches("/me/skills/abc123").map((r) => r.destination)).toEqual(["/me/skills?tab=mine"]);
  });

  it("never catch the QuickSetup page (KOBE-993)", () => {
    expect(matches("/me/skills/quick-setup")).toEqual([]);
  });

  it("never catch the Workbench editor", () => {
    expect(matches("/me/skills/drafts/abc")).toEqual([]);
  });
});
