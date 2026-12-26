import type { CatalogEntry } from "../build.js";

export const coreEntries: readonly CatalogEntry[] = [
  ["get", "/v1/team", "Get the active team, the caller's role and permissions"],
  [
    "get",
    "/v1/team/attention",
    "Count what needs a Workspace admin's attention",
    "Team admins and Workspace memory stewards: only the queues their role may act on (KOBE-850).",
  ],
  [
    "get",
    "/v1/team/summary",
    "Summarise the Workspace's runs, failures, usage, approvals and provider errors",
    "Team admins: only the tiles their role may open (KOBE-852). Last 24 h and 7 d; " +
      "rate limited per user (20 a minute), cached for 60 s.",
  ],
  ["get", "/v1/team/apps", "List the member's live MCP Apps", "Team members (`team.chat`)."],
  [
    "post",
    "/v1/team/apps/{appId}/calls",
    "Call a tool of an MCP App's connector",
    "Team members (`team.chat`). Decided and audited by the server; body is capped at 64 KiB.",
  ],
  [
    "post",
    "/v1/team/apps/{appId}/links",
    "Decide an MCP App's request to open a link",
    "Team members (`team.chat`). `open` for an allowlisted origin or a confirmed link, else `confirm`; `opened: true` records the open (host only).",
  ],
  [
    "get",
    "/v1/team/apps/{appId}/frame",
    "Serve the sandboxed HTML document of an approved MCP App",
    "HTML frame; only pinned and approved bytes, for the team named in the query.",
  ],
  [
    "get",
    "/v1/team/apps/{appId}/template",
    "Get an MCP App's approved template as JSON",
    "Team members (`team.chat`). JSON only, never `text/html`.",
  ],
  [
    "get",
    "/v1/team/apps/{appId}/tools",
    "List the tools an MCP App's bridge may call",
    "Team members (`team.chat`). Rate limited like calls.",
  ],
  ["get", "/v1/team/audit", "List the team's audit events", "Team admins (`team.audit.read`)."],
  [
    "get",
    "/v1/team/audit/events/{id}",
    "Show one of the team's audit events (a permalink)",
    "Team admins (`team.audit.read`).",
  ],
  [
    "get",
    "/v1/team/audit/export",
    "Download the team's audit events for a date range",
    "Team admins (`team.audit.read`). CSV or JSONL download.",
  ],
  [
    "get",
    "/v1/team/break-glass",
    "List site admin break-glass grants on the team",
    "Team admins (`team.audit.read`). A legal hold hides the reason and subject.",
  ],
  [
    "get",
    "/v1/team/budgets",
    "Get the team's budgets and per-member budgets",
    "Team admins (`team.budgets.manage`).",
  ],
  [
    "put",
    "/v1/team/budgets/eval-cap",
    "Set or clear the team's eval spend cap",
    "Team admins (`team.budgets.manage`).",
  ],
  [
    "delete",
    "/v1/team/budgets/members/{userId}",
    "Remove a member's own budget",
    "Team admins (`team.budgets.manage`). 409 `changed_since_approval` when `expected` differs.",
  ],
  [
    "put",
    "/v1/team/budgets/members/{userId}",
    "Set a member's own budget",
    "Team admins (`team.budgets.manage`).",
  ],
  [
    "get",
    "/v1/team/budgets/status",
    "Get the caller's budget status (drives the chat banner)",
    "Team members (`team.read`).",
  ],
  [
    "put",
    "/v1/team/budgets/team",
    "Set the team's budget and per-user request rate",
    "Team admins (`team.budgets.manage`).",
  ],
];
