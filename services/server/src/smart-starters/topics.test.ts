import { describe, expect, it } from "vitest";
import { clusterTopics, topicTerms, type TopicSource } from "./topics.js";

const src = (userId: string, text: string): TopicSource => ({ userId, text });

describe("topicTerms (KOBE-894)", () => {
  it("keeps content words, folds inflections and spelling, drops numbers and stop words", () => {
    expect(topicTerms("Summarise the weekly sales reports for Q4 2026")).toEqual(
      topicTerms("summarizing weekly sale report"),
    );
    expect(topicTerms("Help me with a chart")).toEqual(["chart"]);
    expect(topicTerms("2026 42 ok")).toEqual([]);
  });
});

describe("clusterTopics (KOBE-894, SS1)", () => {
  it("keeps only topics at least three distinct members asked about", () => {
    const topics = clusterTopics([
      src("a", "Weekly sales summary"),
      src("b", "Summarize weekly sales"),
      src("c", "weekly sales summary please"),
      src("a", "Chart of lakehouse table"),
      src("a", "Lakehouse table chart"),
      src("a", "chart the lakehouse table"),
      src("b", "lakehouse table chart"),
    ]);
    expect(topics).toHaveLength(1);
    expect(topics[0]).toMatchObject({ memberCount: 3, threadCount: 3 });
  });

  it("does not merge topics that share a single word", () => {
    const topics = clusterTopics([
      src("a", "Weekly sales summary"),
      src("b", "Sales chart by region"),
      src("c", "Sales pipeline forecast"),
    ]);
    expect(topics).toEqual([]);
  });

  it("ranks by members, caps the topics and the samples, one sample per member first", () => {
    const many = ["a", "b", "c", "d", "e", "f", "g"].flatMap((u) => [
      src(u, "Draft a customer email reply"),
      src(u, "customer email reply draft"),
    ]);
    const three = ["a", "b", "c"].map((u) => src(u, "Review the project plan"));
    const topics = clusterTopics([...three, ...many], { maxTopics: 1, maxSamples: 4 });
    expect(topics).toHaveLength(1);
    expect(topics[0]?.memberCount).toBe(7);
    expect(topics[0]?.threadCount).toBe(14);
    expect(topics[0]?.samples).toHaveLength(4);
  });

  it("cuts long samples and ignores sources without content words", () => {
    const long = `Weekly sales summary ${"x".repeat(500)}`;
    const topics = clusterTopics([
      src("a", long),
      src("b", "weekly sales summary"),
      src("c", "Weekly sales summary"),
      src("d", "2026"),
    ]);
    expect(topics[0]?.samples.every((s) => s.length <= 120)).toBe(true);
    expect(topics[0]?.memberCount).toBe(3);
  });

  it("is deterministic whatever the input order", () => {
    const input = [
      src("a", "Weekly sales summary"),
      src("b", "Summarize weekly sales"),
      src("c", "weekly sales summary please"),
      src("d", "Review the project plan"),
    ];
    expect(clusterTopics([...input].reverse())).toEqual(clusterTopics(input));
  });
});
