/**
 * The web app's page routes (KOBE-1082): every `page.tsx` under `apps/web/app`, route groups
 * left out, in Next's `[param]` syntax. A web vital's `route` label is one of these (or
 * `other`), so its cardinality is bounded by the code, never by what a browser sends.
 * `scripts/web-routes.test.mjs` fails when a page is added or removed without updating this list.
 */
export const WEB_ROUTE_PATTERNS = [
  "/",
  "/admin",
  "/admin/site",
  "/admin/site/[section]",
  "/admin/site/appearance",
  "/admin/site/audit",
  "/admin/site/audit-forwarding",
  "/admin/site/backup",
  "/admin/site/break-glass",
  "/admin/site/connectors",
  "/admin/site/egress",
  "/admin/site/gallery/[id]",
  "/admin/site/health",
  "/admin/site/invites",
  "/admin/site/isolation",
  "/admin/site/legal-hold",
  "/admin/site/memory",
  "/admin/site/models",
  "/admin/site/observability",
  "/admin/site/policy-floor",
  "/admin/site/portable-break-glass",
  "/admin/site/retention",
  "/admin/site/roles",
  "/admin/site/settings",
  "/admin/site/skill-blocklist",
  "/admin/site/skill-registry",
  "/admin/site/skill-repos",
  "/admin/site/skill-review",
  "/admin/site/skill-review/[id]",
  "/admin/site/skill-tags",
  "/admin/site/skill-tags/catalog/[id]",
  "/admin/site/skill-tags/catalog/[id]/edit",
  "/admin/site/sso",
  "/admin/site/sso-mappings",
  "/admin/site/teams",
  "/admin/site/usage",
  "/admin/site/users",
  "/admin/team",
  "/admin/team/[section]",
  "/admin/team/agent-evaluation",
  "/admin/team/agents/[id]",
  "/admin/team/agents/[id]/cases",
  "/admin/team/agents/[id]/cases/[caseId]",
  "/admin/team/agents/[id]/evals/[evalId]",
  "/admin/team/agents/new",
  "/admin/team/audit",
  "/admin/team/break-glass",
  "/admin/team/budgets",
  "/admin/team/connectors",
  "/admin/team/default-agent",
  "/admin/team/egress",
  "/admin/team/follow-ups",
  "/admin/team/git",
  "/admin/team/inventory",
  "/admin/team/invites",
  "/admin/team/members",
  "/admin/team/memory",
  "/admin/team/models",
  "/admin/team/policy",
  "/admin/team/retention",
  "/admin/team/schedules",
  "/admin/team/skill-review",
  "/admin/team/skills",
  "/admin/team/skills/[id]",
  "/admin/team/smart-starters",
  "/admin/team/storage",
  "/admin/team/usage",
  "/agents",
  "/agents/[id]",
  "/agents/[id]/cases",
  "/agents/[id]/cases/[caseId]",
  "/agents/new",
  "/docs/[[...slug]]",
  "/forgot-password",
  "/invite",
  "/link-sign-in",
  "/me/approvals",
  "/me/connectors",
  "/me/folders",
  "/me/folders/[id]",
  "/me/memory",
  "/me/projects",
  "/me/projects/[id]",
  "/me/schedules",
  "/me/settings",
  "/me/shared-cases",
  "/me/sign-in-methods",
  "/me/skills",
  "/me/skills/catalog/[id]",
  "/me/skills/drafts/[id]",
  "/me/skills/evals/[id]",
  "/me/skills/quick-setup",
  "/reset-password",
  "/setup",
  "/sign-in",
  "/threads",
  "/tree",
] as const;

/** Reported for a path that matches no page. */
export const OTHER_ROUTE = "other";

type Segment =
  | { readonly kind: "static"; readonly text: string }
  | { readonly kind: "param" }
  | { readonly kind: "catchAll"; readonly optional: boolean };

interface Pattern {
  readonly label: string;
  readonly segments: readonly Segment[];
}

const CATCH_ALL = /^\[(\[)?\.\.\.[A-Za-z]+\](\])?$/;
const PARAM = /^\[[A-Za-z]+\]$/;

function segmentOf(s: string): Segment {
  const all = CATCH_ALL.exec(s);
  if (all) return { kind: "catchAll", optional: all[1] === "[" };
  if (PARAM.test(s)) return { kind: "param" };
  return { kind: "static", text: s };
}

/** `[id]` → `:id`, `[...x]` and `[[...x]]` → `*`: the metrics' label values allow no brackets. */
export function routeLabel(pattern: string): string {
  return pattern
    .split("/")
    .map((s) => {
      const seg = segmentOf(s);
      if (seg.kind === "catchAll") return "*";
      if (seg.kind === "param") return `:${s.slice(1, -1)}`;
      return s;
    })
    .join("/");
}

const FOLDED = "\u0000";

const RANK = { static: 0, param: 1, catchAll: 2 } as const;

/** Next's precedence: segment by segment, a static segment before a param before a catch-all. */
function compare(a: Pattern, b: Pattern): number {
  const n = Math.max(a.segments.length, b.segments.length);
  for (let i = 0; i < n; i += 1) {
    const x = a.segments[i];
    const y = b.segments[i];
    if (x === undefined || y === undefined) return x === undefined ? -1 : 1;
    const d = RANK[x.kind] - RANK[y.kind];
    if (d !== 0) return d;
  }
  return 0;
}

const PATTERNS: readonly Pattern[] = WEB_ROUTE_PATTERNS.map((p) => ({
  label: routeLabel(p),
  segments: p
    .split("/")
    .filter((s) => s !== "")
    .map(segmentOf),
})).sort(compare);

function matches(pattern: Pattern, path: readonly string[]): boolean {
  for (let i = 0; i < pattern.segments.length; i += 1) {
    const seg = pattern.segments[i];
    if (seg === undefined) return false;
    if (seg.kind === "catchAll") return path.length > i || (seg.optional && path.length === i);
    const part = path[i];
    if (part === undefined) return false;
    if (seg.kind === "static" && seg.text !== part) return false;
  }
  return path.length === pattern.segments.length;
}

/**
 * The page a reported route template belongs to, as a label (`/threads`, `/agents/:id`,
 * `/docs/*`), or `other`. The browser folds ids into `[id]`, which only a param matches.
 */
export function webRouteOf(template: string): string {
  // A folded id never equals a static segment.
  const path = template
    .split("/")
    .filter((s) => s !== "")
    .map((s) => (s.startsWith("[") ? FOLDED : s));
  return PATTERNS.find((p) => matches(p, path))?.label ?? OTHER_ROUTE;
}
