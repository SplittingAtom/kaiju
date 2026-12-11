# KOBE-982: Skill builder beside the chat: Test tab crashes (nested thread list runtime)

- **Status:** in review (PR pending)
- **Branch / worktree:** `kobe-982-builder-test-tab` in `../Kaiju-wt982`

## Cause

`BuilderTest` renders `SkillTestPane`, whose `TestChat` calls `useKaijuRuntime` →
`useRemoteThreadListRuntime`. In the artifact column that hook runs inside the conversation's
`AssistantRuntimeProvider`, and assistant-ui (0.15) refuses: it checks
`useAui().threadListItem.source` and throws unless `allowNesting` (which makes the inner runtime a
no-op). The Workbench page has no outer runtime, so it worked there.

## Fix

- `IsolatedRuntimeScope` (`apps/web/components/chat/kaiju-runtime.tsx`):
  `<AuiProvider extends={null} config={AuiConfig({})}>`, assistant-ui's documented way to isolate
  a subtree from the parent client. `TestChat` is rendered below it, so its runtime hook sees no
  outer thread list. `AssistantRuntimeProvider` already isolates its own client (`aui` defaults to
  `null`), so nothing else in the test chat reads the outer conversation. On the Workbench page
  the scope's parent is the default client, as before: behaviour unchanged. The `generation` key
  (New test chat) moved onto the scope, remounting both.
- `SectionBoundary` (`apps/web/components/skills/builder/section-boundary.tsx`) wraps each builder
  section: a failure shows "The <Section> section could not be shown…" with **Try again** in that
  tab only; the header, other sections and the conversation keep working.
- The agent builder's test pane (`admin/team/agent-builder/test-pane.tsx`) has the same shape but
  is only on the console page (no outer runtime), so it is left as is; it can use
  `IsolatedRuntimeScope` if it ever moves beside the chat.

## Guide

No change: the guide already describes the Test tab and Save as eval case beside the chat
(`docs/guide/agents/skills.md`); this restores that documented behaviour. The section error
message is a fallback for an unexpected failure, not a feature to document.

## Evidence

- RED then GREEN: `apps/web/components/skills/builder/builder-test-in-chat.test.tsx`
  - the test pane inside an outer chat runtime (as the artifact column): failed with the nesting
    error before the fix; now sends, shows the answer and offers **Save as eval case**.
  - a failing Test section (mocked) shows its error in the Test tab; Files still opens; Try again
    recovers. Fails without the boundary.
- Browser: `e2e/browser/tests/skill-builder.spec.ts` step 6 opens Test, sends one message, waits
  for an answer and **Save as eval case** (last step, since the test box shares the chat's
  "Message" name). Runs on gate1 after the coordinator's deploy.
- `pnpm verify`: see PR.
