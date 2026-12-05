import { describe, expect, it } from "vitest";
import { GALLERY_METRICS_WINDOW_DAYS, galleryMetricsResponseSchema } from "./index.js";

const ID = "11111111-1111-4111-8111-111111111111";
const NOW = "2026-12-05T12:00:00.000Z";

const valid = {
  windowDays: 30,
  since: "2026-11-05T12:00:00.000Z",
  generatedAt: NOW,
  agents: [
    {
      agentId: ID,
      runs: 3,
      lastRunAt: NOW,
      tokens: 1200,
      workspaces: 2,
      schedules: { active: 1, paused: 1 },
    },
  ],
};

describe("gallery metrics contract (KOBE-891)", () => {
  it("is a 30-day window", () => {
    expect(GALLERY_METRICS_WINDOW_DAYS).toBe(30);
  });

  it("accepts counts and timestamps per gallery agent", () => {
    expect(galleryMetricsResponseSchema.parse(valid)).toEqual(valid);
    const idle = { ...valid.agents[0], runs: 0, lastRunAt: null, tokens: 0, workspaces: 0 };
    expect(galleryMetricsResponseSchema.safeParse({ ...valid, agents: [idle] }).success).toBe(true);
  });

  it("refuses any Workspace identity or extra field", () => {
    const leaky = { ...valid.agents[0], workspaceIds: [ID] };
    expect(galleryMetricsResponseSchema.safeParse({ ...valid, agents: [leaky] }).success).toBe(
      false,
    );
    expect(galleryMetricsResponseSchema.safeParse({ ...valid, teams: [] }).success).toBe(false);
  });

  it("refuses negative or fractional counts", () => {
    for (const runs of [-1, 1.5]) {
      const bad = { ...valid.agents[0], runs };
      expect(galleryMetricsResponseSchema.safeParse({ ...valid, agents: [bad] }).success).toBe(
        false,
      );
    }
  });
});
