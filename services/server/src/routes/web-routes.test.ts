import { describe, expect, it } from "vitest";
import { normalizeRoute } from "./web-vitals.js";
import { OTHER_ROUTE, WEB_ROUTE_PATTERNS, routeLabel, webRouteOf } from "./web-routes.js";

describe("web route patterns (KOBE-1082)", () => {
  // That the list equals the web app's pages is checked by scripts/web-routes.test.mjs, so a
  // web change does not make the server's suites run (the affected plan, KOBE-927).
  it("every label is a valid metric label value (no brackets)", () => {
    for (const p of WEB_ROUTE_PATTERNS) {
      expect(routeLabel(p)).toMatch(/^[A-Za-z0-9_.:/{}*@+-]{1,128}$/);
    }
  });

  it("maps a reported template to its page, static before param before catch-all", () => {
    expect(webRouteOf("/")).toBe("/");
    expect(webRouteOf("/threads")).toBe("/threads");
    expect(webRouteOf("/agents/[id]")).toBe("/agents/:id");
    expect(webRouteOf("/agents/new")).toBe("/agents/new");
    expect(webRouteOf("/agents/[id]/cases/[id]")).toBe("/agents/:id/cases/:caseId");
    expect(webRouteOf("/admin/site/settings")).toBe("/admin/site/settings");
    expect(webRouteOf("/admin/site/whatever")).toBe("/admin/site/:section");
    expect(webRouteOf("/docs")).toBe("/docs/*");
    expect(webRouteOf("/docs/admin/metrics")).toBe("/docs/*");
  });

  it("anything else is `other`: the label never grows with what a browser sends", () => {
    for (const path of ["/nope", "/threads/extra/segments", "/agents/new/edit", "/[id]/[id]"]) {
      expect(webRouteOf(path), path).toBe(OTHER_ROUTE);
    }
    expect(webRouteOf(normalizeRoute("/a/b/c/d/e/f/g/h/i"))).toBe(OTHER_ROUTE);
    // A folded id never matches a static segment.
    expect(webRouteOf("/[id]")).toBe(OTHER_ROUTE);
    const labels = new Set(WEB_ROUTE_PATTERNS.map(routeLabel));
    for (let i = 0; i < 200; i += 1) {
      const route = webRouteOf(normalizeRoute(`/x${i}/y${i}`));
      expect(labels.has(route) || route === OTHER_ROUTE).toBe(true);
    }
  });
});
