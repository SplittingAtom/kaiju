/**
 * Live changes of one Workbench draft (KOBE-961): one EventSource on
 * `GET /v1/skills/drafts/<id>/changes` (protocol `skill-draft-changes.ts`). Every (re)connect
 * starts with `skill_draft.state`, the draft's current revision, which the editor compares with
 * what it shows (the catch-up after a dropped stream or sleep); `skill_draft.changed` follows on
 * each new revision, held edit or agent turn. The browser reconnects by itself after a drop; a
 * draft that is `gone` for the viewer ends the stream for good.
 */
import {
  SKILL_DRAFT_CHANGE_EVENT_TYPES,
  skillDraftChangeSchema,
  type SkillDraftChange,
} from "@kaiju/protocol";
import "../security/zod-jitless";
import { browserEventSource, type EventSourceFactory } from "../chat/stream";

export function draftChangesUrl(teamId: string, draftId: string): string {
  return `/v1/skills/drafts/${encodeURIComponent(draftId)}/changes?${new URLSearchParams({ team: teamId }).toString()}`;
}

/** Opens the stream; `onChange` hears every valid message. Returns the close function. */
export function followDraftChanges(
  url: string,
  onChange: (change: SkillDraftChange) => void,
  factory: EventSourceFactory = browserEventSource,
): () => void {
  const source = factory(url);
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    source.close();
  };
  for (const type of SKILL_DRAFT_CHANGE_EVENT_TYPES)
    source.addEventListener(type, (event) => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(event.data);
      } catch {
        return;
      }
      const change = skillDraftChangeSchema.safeParse(parsed);
      if (!change.success || closed) return;
      onChange(change.data);
      if (change.data.gone) close();
    });
  return close;
}
