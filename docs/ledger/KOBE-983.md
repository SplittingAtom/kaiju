# KOBE-983: MCP-2 research + spec: Skills over MCP (SEP-2640, `io.modelcontextprotocol/skills`)

- **Status:** merged (PR #966); earlier: in review, PR #966 (spec only; no product code; decisions answered 2026-12-16)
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

## Decisions by Chris (2026-12-16)

All nine answered; folded into spec §13 and the sections they touch.

- MS-1 bound Catalog skill with Copy to Workbench (as recommended).
- MS-2 **automatic with connector** (not the recommendation): approved skills are installed in
  every Workspace that has the connector on, removed when it is turned off; Workspace admins can
  only turn a skill off (sticky opt-out, audited). The spec keeps the opt-out across connector
  off/on: it is keyed by the Catalog skill and is a decision about the skill (spec §5.2).
  Reworked §4 D22 row, §5.2, §6, §9, §10, §11, build plan MS-D and the test plan.
- MS-3 last approved version keeps serving while a change waits.
- MS-4 fetch once when the Site admin opens the review (documented reading of the extension).
- MS-5 evals optional.
- MS-6 `<connector>-<skill>` naming.
- MS-7 extension limits: 512 files, 16 MiB, `SKILL.md` 1 MiB.
- MS-8 connector's admin credential; loads only where the member can use the connector.
- MS-9 D27 amendment approved as written.

## Open questions

None.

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
