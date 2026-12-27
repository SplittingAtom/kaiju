# KOBE-941 / KOBE-942: composer and answer polish (Chris 2026-12-08)

- **Status:** merged (PR #869); earlier: in review (one PR for both)

## KOBE-941

- A rated thumb (Good answer / Bad answer) is drawn solid (`[&_svg]:fill-current`, marked
  `data-rated`); clicking again clears it back to an outline. `answer-feedback.tsx`.
- A started conversation shows no agent icon under the composer: `AgentChips` takes `icon={false}`
  there (`composer-selectors.tsx`), keeping Dangerous / Suspended / Archived. The draft picker, the
  shared-thread banner and the run status line keep the icon. Seven tests that asserted the chip in
  a started conversation now assert its absence; icon rendering stays covered by
  `components/agents/agent-icon.test.tsx`.

## KOBE-942

- Steering panel status row: no model (the Model selector below the composer shows it).
- Steer moved from the panel into the composer: a **Steer** text button before **Queue**, same
  classes (`RUN_BUTTON`), `aria-keyshortcuts` Ctrl/Meta+Shift+Enter, disabled with the reason as its
  title. The palette command stays "Steer now". Stop and pause/resume queue stay in the panel.
- The panel is one line tall: status left, controls right in one wrapping row
  (`data-kaiju-steering-row`); the queue and queued app cards add rows only when present.
- e2e `gate5/u19-steering.spec.ts` clicks the composer's Steer.

## Verification

- Affected web tests (composer-selectors, agent-picker, thread-agent, thread-share, answer-feedback,
  steering-panel, steering-queue, status-cues, dictation, conversation, app-context,
  shortcut-keys) pass; `pnpm verify`.
- Visual check on gate1 with the W4 deploy.

## Docs

`chat/composer.md` (Send a message, the agent picker line, Rate an answer), `agents/agents.md`,
`reference/keyboard-shortcuts.md`, `reference/troubleshooting.md`, `whats-new.md`.
