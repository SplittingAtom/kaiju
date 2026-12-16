# KOBE-983: MCP-2 research + spec: Skills over MCP (SEP-2640, `io.modelcontextprotocol/skills`)

- **Status:** in review (spec only; no product code)
- **Branch / worktree:** `kobe-983-mcp-skills-spec` in `../Kobe-wt983`
- **Depends on:** KOBE-990 (spike), KOBE-1011 (dual-era upstream client), KOBE-1012 (stored
  protocol per connector); all merged.
- **Docs:** no guide change: a spec changes nothing a member, admin or agent sees. The guide
  impact of the build is listed in the spec (§11). **release-note: none** (spec document only,
  nothing user-visible ships).

## Plan

1. Read the ticket, the KOBE-990 ledger, mcp-apps-host §5 (template pinning), and the code:
   mcp-proxy (`ui-resources.ts`, `mcp.ts`, `stored-protocol.ts`, `upstream-era.ts`), server
   connectors (`pin.ts`, `drift.ts`, `template-*.ts`, `probe-credential.ts`), server skills
   (`materialize.ts`, `import/service.ts`, `scan-pool.ts`, `limits.ts`, `registry/*`), db
   (`schema/registry.ts`, `schema/connectors.ts`, `tenancy/*`), sandbox-agent skills store.
2. Read SEP-2640, the extension overview and full text, the client matrix, and how Claude /
   Claude Code consume connector skills.
3. Write `docs/specs/mcp-skills.md` with the mapping, security, UI, docs impact, build plan,
   test plan and open decisions.

## Decisions

Taken in the spec (not open):

- Modern era only: the extension is specified against base revision 2026-07-28 and has no
  `initialize` form; KOBE-1011/1012 already give Kaiju the modern client and the stored
  `server/discover` result to check the declaration.
- `"dynamic"` skills are declined (cannot be pinned); `resources/directory/read` is not used.
- `allowed-tools` and other permission-widening frontmatter are ignored (Kaiju skills never grant).
- Nested `SKILL.md` files are never registered as skills.
- Sandbox path unchanged: approved bytes become a Kaiju bundle served by hash through the
  existing skill route; `/v1/mcp` keeps refusing `resources/*` and `skills/*`.

## Open questions (for Chris)

Spec §13, MS-1..MS-9, one per line:

- MS-1 bound Catalog skill vs plain import (recommend bound, plus Copy to Workbench).
- MS-2 Workspace admins install from the Catalog where the connector is enabled; Default tag
  follows enablement (recommended) vs auto-install on approval.
- MS-3 keep serving the approved version while a change waits (recommended) vs take it out.
- MS-4 fetch once at the Site admin's review to scan (recommended, a documented deviation from
  "no fetch at approval") vs lazy run-time fetch without a scan.
- MS-5 evals optional (recommended) vs required scorecard.
- MS-6 Kaiju name `<connector>-<skill>` (recommended) vs server name with collision refusal.
- MS-7 accept up to 512 files / 16 MiB with a 1 MiB SKILL.md cap (recommended) vs today's
  upload limits.
- MS-8 probe credential only, load only where the connector is usable (recommended); no
  per-member skill content.
- MS-9 D27 amendment wording as written in the spec.

## Findings worth keeping

- SEP-2640 is Final (created 2026-04-23). Entries carry verbatim frontmatter and a complete
  manifest `{uri, digest "sha256:…", size}`; approval MUST bind to all digests; hosts MUST verify
  size, digest and frontmatter; limits 512 files / 16 MiB per skill.
- The extension forbids fetching "on connection, listing, or approval"; Kaiju's scan-before-approve
  needs the bytes, hence MS-4.
- Claude Code: skills named `<server>:<skill>`, per-version approval outside auto mode, Anthropic
  scans Directory connector skills, at most 100 skills per server, `.zip` and system files refused.
- Kaiju's existing pieces fit: probe credential (KOBE-431), template pinning/drift (KOBE-433),
  governed import origin (KOBE-344), Registry publisher column, scan pool, blocklist by package
  hash, read-only sandbox skill store.

## Evidence

- Sources (cited in spec §2): https://modelcontextprotocol.io/seps/2640-skills-extension,
  https://modelcontextprotocol.io/extensions/skills/overview,
  https://github.com/modelcontextprotocol/ext-skills/blob/main/specification/beta/skills.mdx,
  https://modelcontextprotocol.io/extensions/client-matrix,
  https://claude.com/changelog/mcp-servers-now-deliver-skills,
  https://code.claude.com/docs/en/mcp#use-skills-from-mcp-servers.
- `pnpm format` on the changed files; PR CI (see PR).
