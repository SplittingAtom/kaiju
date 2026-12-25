// KOBE-1082: the server's list of web page patterns (the `route` label of kaiju_web_vital_*) equals
// the web app's pages. Here, not in a package's tests: a server test naming the web app's folder
// would make every web change run the server's suites (scripts/affected, KOBE-927).
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const APP = join(ROOT, "apps", "web", "app");
const LIST = join(ROOT, "services", "server", "src", "routes", "web-routes.ts");

/** Every page.tsx under the app folder as a route; route groups `(x)` are not in the URL. */
function pages() {
  const routes = readdirSync(APP, { recursive: true, encoding: "utf8" })
    .map((f) => f.replaceAll("\\", "/"))
    .filter((f) => f === "page.tsx" || f.endsWith("/page.tsx"))
    .map((f) => {
      const segments = f
        .split("/")
        .slice(0, -1)
        .filter((s) => !(s.startsWith("(") && s.endsWith(")")));
      return `/${segments.join("/")}`;
    });
  return [...new Set(routes)].sort();
}

function listed() {
  const text = readFileSync(LIST, "utf8");
  const body = /WEB_ROUTE_PATTERNS = \[([\s\S]*?)\] as const/.exec(text)?.[1];
  assert.ok(body, "WEB_ROUTE_PATTERNS not found in web-routes.ts");
  return [...body.matchAll(/"([^"]+)"/g)].map((m) => m[1]).sort();
}

test("WEB_ROUTE_PATTERNS lists exactly the web app's pages (a new page gets its own label)", () => {
  assert.deepEqual(listed(), pages());
});
