import { describe, expect, it } from "vitest";
import nextConfig from "../../../next.config";
import { consoleHref, sectionHref, SITE_SECTIONS } from "./registry";

/** KOBE-257: the install console became the Site console; old bookmarks keep working. */
describe("Site console URLs", () => {
  it("redirects every old /admin/install path to /admin/site permanently", async () => {
    const rules = (await nextConfig.redirects?.()) ?? [];
    // One rule: `:path*` matches zero or more segments, so the bare /admin/install too.
    expect(rules.filter((r) => r.source.startsWith("/admin/install"))).toEqual([
      { source: "/admin/install/:path*", destination: "/admin/site/:path*", permanent: true },
    ]);
  });

  it("links only to /admin/site, never to the old path", () => {
    expect(consoleHref("site")).toBe("/admin/site");
    for (const section of SITE_SECTIONS) {
      // A list that moved out of the console (KOBE-570) links to its new page instead.
      if (section.status.kind === "moved") continue;
      expect(sectionHref(section)).toBe(`/admin/site/${section.id}`);
    }
  });
});

/** KOBE-321: the Workbench replaced the skill editors; their links land on the Skills page. */
describe("retired skill editor URLs", () => {
  it("send the old editors to the Skills page, never catching the Workbench editor", async () => {
    const rules = (await nextConfig.redirects?.()) ?? [];
    const skills = rules.filter((r) => r.source.includes("skills"));
    expect(skills).toEqual([
      { source: "/me/skills/new", destination: "/me/skills?tab=workbench", permanent: true },
      {
        source: "/admin/team/skills/new",
        destination: "/me/skills?tab=workbench",
        permanent: true,
      },
      // KOBE-452: the Skills panel's short address.
      { source: "/skills", destination: "/me/skills", permanent: false },
      { source: "/skills/:path*", destination: "/me/skills/:path*", permanent: false },
      {
        source: "/me/skills/:id((?!quick-setup$)[^/]+)",
        destination: "/me/skills?tab=mine",
        permanent: false,
      },
    ]);
    // `:id` is one segment: /me/skills/drafts/<id> is the editor, not a redirect.
    expect(
      skills.some((r) => r.source.startsWith("/me/skills") && r.source.includes(":path")),
    ).toBe(false);
  });
});
