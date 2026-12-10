import { describe, expect, it, vi } from "vitest";
import type { EventSourceLike } from "../chat/stream";
import { draftChangesUrl, followDraftChanges } from "./draft-changes";

const DRAFT = "0b7c3f8e-1d2a-4c5b-9e6f-7a8b9c0d1e2f";

function fakeSource() {
  const listeners = new Map<string, (e: MessageEvent<string>) => void>();
  const source = {
    readyState: 1,
    onopen: null,
    onerror: null,
    addEventListener: (type: string, fn: (e: MessageEvent<string>) => void) =>
      listeners.set(type, fn),
    close: vi.fn(),
  } satisfies EventSourceLike;
  const emit = (type: string, data: string) =>
    listeners.get(type)?.(new MessageEvent(type, { data }));
  return { source, emit };
}

const change = (extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    draft_id: DRAFT,
    rev: 2,
    revision: null,
    agent_turn: false,
    queued_edits: 0,
    gone: false,
    ...extra,
  });

describe("draft changes feed (KOBE-961)", () => {
  it("names the draft and the team", () => {
    expect(draftChangesUrl("t-1", DRAFT)).toBe(`/v1/skills/drafts/${DRAFT}/changes?team=t-1`);
  });

  it("hands on valid changes only, and closes once the draft is gone", () => {
    const { source, emit } = fakeSource();
    const seen = vi.fn();
    followDraftChanges("/x", seen, () => source);
    emit("skill_draft.state", change());
    emit("skill_draft.changed", "{not json");
    emit("skill_draft.changed", change({ rev: -1 }));
    expect(seen).toHaveBeenCalledTimes(1);
    emit("skill_draft.changed", change({ gone: true, rev: 0 }));
    expect(seen).toHaveBeenCalledTimes(2);
    expect(source.close).toHaveBeenCalledTimes(1);
    emit("skill_draft.changed", change());
    expect(seen).toHaveBeenCalledTimes(2);
  });
});
