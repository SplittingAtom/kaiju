import { getTableColumns } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { skillDrafts } from "./skill-drafts.js";

describe("skill_drafts columns (KOBE-969)", () => {
  it("no longer has agent_told_rev: the agent-told mark lives in skill_draft_thread_told (KOBE-963)", () => {
    // The schema uses snake_case casing: column keys map to snake_case names.
    const keys = Object.keys(getTableColumns(skillDrafts));
    expect(keys).not.toContain("agentToldRev");
    expect(keys).toContain("syncedRev");
  });
});
