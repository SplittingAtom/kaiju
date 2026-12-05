# KOBE-901: Show the agent icon instead of its name in the composer agent chip and the Steering panel

- **Status:** in review (PR pending)
- **Branch / worktree:** `kobe-901-agent-icon` in `../Kaiju-wt901`
- **Depends on:** none

## Plan

1. Server: `agent_icon` on the thread detail (next to `agent_name`) and `icon` on
   `GET /v1/agents/runnable`, both from the version in effect (pinned version for the thread, the
   current published version for runnable), not the agent's unpublished draft.
2. Web: one icon resolution (`components/agents/agent-icon.tsx`) for the builder, the chip, the
   Steering panel and the picker list.
3. Chip and Steering panel: round icon-only badge, name as accessible name and tooltip.
4. Guide: agents.md, composer.md, whats-new.md.

## Decisions

- Icon from the version in effect: the thread detail reads `frontmatter->'icon'` of the pinned
  version (`services/server/src/agents/version-icon.ts`); runnable now reads it from the current
  version's frontmatter, which it already loads for model/starters (before: the draft's icon).
  The agent's name still comes from the agent record, as before (out of scope).
- Resolution: an `AGENT_ICONS` name is its glyph; a non-ASCII value (an older emoji) is text;
  empty, missing or an unknown ASCII name is the default agent glyph (lucide `Bot`). The builder
  keeps its own view (`AgentIconGlyph`: unknown name shown as text, so the author sees what is
  stored), moved to the shared file.
- The badge is a focusable `role="img"` span (Tab stop) with `aria-label` = the agent's name and
  the repo tooltip (`components/ui/tooltip`), with its own provider (300 ms, like IconAction) so it
  works in every surface (shared-thread banner too). It now sits in the Tab order before the model
  picker below the composer (`composer-selectors.test.tsx` updated).
- Accessible name is the bare agent name (as the ticket says), not "Agent: name".
- Picker list shows each agent's icon before its name (cheap: the runnable list carries it).
- Dangerous, Suspended and Archived chips unchanged.

## Open questions (for Chris or the coordinator)

- ac-4 gate1 browser check is the coordinator's (after deploy): open a started thread with an
  agent, check the round icon chip and its tooltip, and the Steering panel row during a run.

## Evidence (acceptance criteria → test or command output)

- ac-1: `components/chat/agent-picker.test.tsx` ("round chip… KOBE-901", "default agent glyph"),
  `composer-selectors.test.tsx`, `thread-agent.test.tsx`, `thread-share.test.tsx` (chip by
  `data-kaiju-agent-chip` + aria-label); `components/agents/agent-icon.test.tsx` (badge, tooltip).
- ac-2: `components/chat/steering-panel.test.tsx` "the agent's icon in row 1 (KOBE-901)".
- ac-3: `services/server/src/agents/agents-runnable.db.test.ts` "the agent's icon comes from the
  version in effect (KOBE-901)" (published icon wins over a later draft edit; null without icon);
  `threads.list.db.test.ts` updated; resolution tests in `agent-icon.test.tsx`.
- ac-4: guide `docs/guide/agents/agents.md`, `docs/guide/chat/composer.md`,
  `docs/guide/whats-new.md`; e2e `e2e/browser/tests/gate-apps/explorer.spec.ts` now finds the chip
  by its accessible name. gate1 browser check: coordinator, after deploy.
