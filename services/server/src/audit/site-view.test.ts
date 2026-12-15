import { randomUUID } from "node:crypto";
import { AUDIT_EVENTS, AUDIT_VIA_AGENT_KEY } from "@kaiju/db";
import { describe, expect, it } from "vitest";
import { FORBIDDEN_FIELDS } from "../testing/site-wall-probe.js";
import {
  SITE_CONTENT_KEYS,
  SITE_HIDDEN_BY_ACTION,
  SITE_SHOWN_CONTENT_BY_ACTION,
  SITE_HIDDEN_TARGET_KEYS,
  SITE_SEARCH_WALL,
  SITE_VIEW_TARGET_KEYS,
  siteViewEvent,
} from "./site-view.js";

/** KOBE-666 (Gate C decision 3): the Site audit view of Workspace events is an allow-list. */
const team = randomUUID();

/** Every metadata key a Workspace (team or any-scope) event may record. */
const workspaceKeys = new Set(
  Object.values(AUDIT_EVENTS)
    .filter((e) => e.scope !== "site")
    .flatMap((e) => Object.keys(e.target.shape)),
);

describe("Site audit view (KOBE-666)", () => {
  it("classifies every Workspace event key exactly once (a new key must be decided)", () => {
    const unclassified = [...workspaceKeys].filter(
      (k) => !SITE_VIEW_TARGET_KEYS.has(k) && !SITE_HIDDEN_TARGET_KEYS.has(k),
    );
    expect(unclassified).toEqual([]);
    const both = [...SITE_VIEW_TARGET_KEYS].filter((k) => SITE_HIDDEN_TARGET_KEYS.has(k));
    expect(both).toEqual([]);
    // No stale entries: every allowed key is one some Workspace event declares.
    expect([...SITE_VIEW_TARGET_KEYS].filter((k) => !workspaceKeys.has(k))).toEqual([]);
    for (const action of Object.keys(SITE_HIDDEN_BY_ACTION))
      expect(Object.keys(AUDIT_EVENTS)).toContain(action);
  });

  it("shows a content-like key of a Workspace event only where it was reviewed (KOBE-972)", () => {
    const shown: Record<string, string[]> = {};
    for (const [action, e] of Object.entries(AUDIT_EVENTS)) {
      if (e.scope === "site") continue;
      const hidden = SITE_HIDDEN_BY_ACTION[action] ?? [];
      const keys = Object.keys(e.target.shape)
        .filter((k) => SITE_CONTENT_KEYS.has(k) && SITE_VIEW_TARGET_KEYS.has(k))
        .filter((k) => !hidden.includes(k))
        .sort();
      if (keys.length > 0) shown[action] = keys;
    }
    // A new name/from/to/value/reason on a Workspace event needs a review entry (or a hide).
    expect(shown).toEqual(SITE_SHOWN_CONTENT_BY_ACTION);
  });

  it("never allows a wall probe field or the via-agent record", () => {
    for (const f of [...FORBIDDEN_FIELDS, AUDIT_VIA_AGENT_KEY])
      expect(SITE_VIEW_TARGET_KEYS.has(f), f).toBe(false);
  });

  it("drops thread-derived and unknown keys from Workspace events, keeps the rest", () => {
    const e = {
      id: "e1",
      action: "memory.suggestion.created",
      teamId: team,
      target: {
        suggestionId: randomUUID(),
        candidateId: randomUUID(),
        passId: randomUUID(),
        threadId: randomUUID(),
        projectId: "p1",
        edited: true,
        somethingNew: "x",
        viaAgent: { threadId: "t", runId: "r", toolCallId: "c" },
      },
    };
    expect(siteViewEvent(e)).toEqual({ ...e, target: { projectId: "p1", edited: true } });
    // The stored event is not changed.
    expect(e.target.threadId).toBeDefined();
  });

  it("hides a folder name, but not a team's name", () => {
    expect(
      siteViewEvent({ action: "thread_folder.created", teamId: team, target: { name: "Mine" } })
        .target,
    ).toEqual({});
    expect(
      siteViewEvent({ action: "identity.team.renamed", teamId: team, target: { name: "Ops" } })
        .target,
    ).toEqual({ name: "Ops" });
  });

  it("hides a folder's old and new names on a rename (KOBE-972), not a move's folder ids", () => {
    expect(
      siteViewEvent({
        action: "thread_folder.renamed",
        teamId: team,
        target: { folderId: "f1", from: "Old", to: "New" },
      }).target,
    ).toEqual({});
    expect(
      siteViewEvent({
        action: "thread_folder.moved",
        teamId: team,
        target: { folderId: "f1", from: "a", to: "b" },
      }).target,
    ).toEqual({ from: "a", to: "b" });
  });

  it("hides a skill draft's name and a tool call's reason text (Chris, 2026-12-14)", () => {
    const draft = {
      action: "skill.draft.created",
      teamId: team,
      target: { draftId: "d1", name: "quarterly-report-for-ada", startedFrom: "thread" },
    };
    expect(siteViewEvent(draft).target).toEqual({ draftId: "d1", startedFrom: "thread" });
    const call = {
      action: "mcp.tool_call",
      teamId: team,
      target: { tool: "mcp__jira__search", reason: "Ada asked about her leave", decision: "deny" },
    };
    expect(siteViewEvent(call).target).not.toHaveProperty("reason");
    expect(siteViewEvent(call).target).toMatchObject({ tool: "mcp__jira__search" });
    // The Workspace's own view keeps both.
    expect(draft.target.name).toBe("quarterly-report-for-ada");
    expect(SITE_SHOWN_CONTENT_BY_ACTION).not.toHaveProperty("skill.draft.created");
    expect(SITE_SHOWN_CONTENT_BY_ACTION).not.toHaveProperty("mcp.tool_call");
  });

  it("hides a team skill's old and new names on a rename (Chris, 2026-12-15)", () => {
    const renamed = {
      action: "skill.team.renamed",
      teamId: team,
      target: { skillId: "s1", from: "ada-weekly", to: "ada-monthly" },
    };
    expect(siteViewEvent(renamed).target).toEqual({ skillId: "s1" });
    expect(renamed.target.from).toBe("ada-weekly");
    expect(SITE_SHOWN_CONTENT_BY_ACTION).not.toHaveProperty("skill.team.renamed");
  });

  it("searches with the same allow-list (KOBE-972)", () => {
    expect(SITE_SEARCH_WALL.visibleKeys).toBe(SITE_VIEW_TARGET_KEYS);
    expect(SITE_SEARCH_WALL.hiddenByAction).toBe(SITE_HIDDEN_BY_ACTION);
  });

  it("shows Site-level events as stored", () => {
    const e = {
      action: "memory.items.exported",
      teamId: null,
      target: { scope: "site", viaAgent: { threadId: "t" } },
    };
    expect(siteViewEvent(e)).toBe(e);
  });
});
