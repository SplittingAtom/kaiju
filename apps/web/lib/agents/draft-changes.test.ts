import { describe, expect, it, vi } from "vitest";
import type { EventSourceLike } from "../chat/stream";
import { agentDraftChangesUrl, galleryDraftTarget, teamDraftTarget } from "./draft-api";
import { followAgentDraftChanges, parseAgentDraftChange } from "./draft-changes";

const change = (extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    agent_id: "a-1",
    rev: 2,
    revision: null,
    agent_turn: false,
    held_changes: 0,
    pending_widenings: 0,
    gone: false,
    ...extra,
  });

describe("agent draft changes (KOBE-1031)", () => {
  it("names the team in the query; gallery drafts need none", () => {
    expect(agentDraftChangesUrl(teamDraftTarget("t-1", "a/1"))).toBe(
      "/v1/agents/a%2F1/draft/changes?team=t-1",
    );
    expect(agentDraftChangesUrl(galleryDraftTarget("g-1"))).toBe(
      "/v1/site/gallery/agents/g-1/draft/changes",
    );
  });

  it("parses the stream's messages and refuses other shapes", () => {
    expect(parseAgentDraftChange(change())?.rev).toBe(2);
    expect(parseAgentDraftChange("not json")).toBeNull();
    expect(parseAgentDraftChange(change({ rev: -1 }))).toBeNull();
    expect(parseAgentDraftChange(change({ revision: { rev: 1 } }))).toBeNull();
    expect(
      parseAgentDraftChange(
        change({
          revision: {
            rev: 2,
            author: { kind: "agent", user_id: "u", name: null, run_id: null },
            summary: "x",
            fields: [],
            at: "2026-12-20T00:00:00Z",
            restored_from: null,
          },
        }),
      )?.revision?.author.kind,
    ).toBe("agent");
  });

  it("closes the stream when the draft is gone", () => {
    const listeners = new Map<string, (e: MessageEvent<string>) => void>();
    const close = vi.fn();
    const source: EventSourceLike = {
      readyState: 1,
      onopen: null,
      onerror: null,
      addEventListener: (t, fn) => listeners.set(t, fn),
      close,
    };
    const seen = vi.fn();
    followAgentDraftChanges("/x", seen, () => source);
    listeners.get("agent_draft.state")?.(new MessageEvent("x", { data: change() }));
    listeners.get("agent_draft.changed")?.(
      new MessageEvent("x", { data: change({ gone: true, rev: 0 }) }),
    );
    listeners.get("agent_draft.changed")?.(new MessageEvent("x", { data: change() }));
    expect(seen).toHaveBeenCalledTimes(2);
    expect(close).toHaveBeenCalledOnce();
  });
});
