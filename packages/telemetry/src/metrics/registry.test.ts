import { describe, expect, it } from "vitest";
import { MetricsRegistry } from "./registry.js";

const TEAM = "0f8fad5b-d9cb-469f-a165-70867728950e";

describe("MetricsRegistry (KOBE-854)", () => {
  it("serves counters, histograms and gauges in the Prometheus text format", async () => {
    const r = new MetricsRegistry();
    const c = r.counter({ name: "kaiju_t_events_total", help: "Events.", labels: ["outcome"] });
    const h = r.histogram({
      name: "kaiju_t_wait_seconds",
      help: "Wait.",
      labels: [],
      buckets: [1, 10],
    });
    const g = r.gauge({ name: "kaiju_t_level", help: "Level.", labels: ["state"] });
    c.inc({ outcome: "ok" });
    c.inc({ outcome: "ok" }, 2);
    h.observe({}, 3);
    g.set({ state: "idle" }, 7);
    const text = await r.text();
    expect(text).toContain("# HELP kaiju_t_events_total Events.");
    expect(text).toContain("# TYPE kaiju_t_events_total counter");
    expect(text).toContain('kaiju_t_events_total{outcome="ok"} 3');
    expect(text).toContain('kaiju_t_wait_seconds_bucket{le="10"} 1');
    expect(text).toContain("kaiju_t_wait_seconds_count 1");
    expect(text).toContain('kaiju_t_level{state="idle"} 7');
    expect(text).not.toContain("otel_scope");
    expect(text).not.toContain("target_info");
    expect(await r.value("kaiju_t_events_total", { outcome: "ok" })).toBe(3);
    expect(await r.value("kaiju_t_wait_seconds")).toBe(1);
  });

  it("observes gauges from a callback at scrape time", async () => {
    const r = new MetricsRegistry();
    let n = 1;
    r.observe({ name: "kaiju_t_awake", help: "Awake.", labels: [] }, () => [
      { labels: {}, value: n },
    ]);
    expect(await r.value("kaiju_t_awake")).toBe(1);
    n = 4;
    expect(await r.value("kaiju_t_awake")).toBe(4);
  });

  it("refuses a disallowed label or name at definition, and a name defined twice", () => {
    const r = new MetricsRegistry();
    expect(() =>
      r.counter({ name: "kaiju_t_total", help: "x", labels: ["user_id" as never] }),
    ).toThrow(/label/);
    expect(() => r.counter({ name: "t_total", help: "x", labels: [] })).toThrow(/kaiju_/);
    r.counter({ name: "kaiju_t2_total", help: "x", labels: [] });
    expect(() => r.counter({ name: "kaiju_t2_total", help: "x", labels: [] })).toThrow(/twice/);
  });

  it("drops labels that were not declared and replaces free-text values", async () => {
    const r = new MetricsRegistry();
    const c = r.counter({ name: "kaiju_t_events_total", help: "x", labels: ["outcome"] });
    c.inc({ outcome: "a prompt with spaces", user_id: "u1" } as never);
    const text = await r.text();
    expect(text).toContain('kaiju_t_events_total{outcome="invalid"} 1');
    expect(text).not.toContain("u1");
  });

  it("caps the series per metric: new label sets past the cap land in overflow", async () => {
    const r = new MetricsRegistry({ maxSeries: 2 });
    const c = r.counter({ name: "kaiju_t_events_total", help: "x", labels: ["model"] });
    for (const m of ["a", "b", "c", "d"]) c.inc({ model: m });
    c.inc({ model: "a" });
    expect(await r.value("kaiju_t_events_total", { model: "a" })).toBe(2);
    expect(await r.value("kaiju_t_events_total", { model: "overflow" })).toBe(2);
    expect(await r.value("kaiju_t_events_total", { model: "c" })).toBe(0);
  });

  it("adds the team label only when the install turns it on, and only as a uuid", async () => {
    const r = new MetricsRegistry();
    const c = r.counter({ name: "kaiju_t_events_total", help: "x", labels: [], team: true });
    c.inc({}, 1, TEAM);
    expect(await r.text()).not.toContain(TEAM);
    r.configure({ teamLabel: true });
    c.inc({}, 1, TEAM);
    c.inc({}, 1, "not a uuid");
    const text = await r.text();
    expect(text).toContain(`kaiju_t_events_total{team="${TEAM}"} 1`);
    expect(text).not.toContain("not a uuid");
  });

  it("lists every metric it defined (for the docs check)", () => {
    const r = new MetricsRegistry();
    r.counter({ name: "kaiju_t_a_total", help: "x", labels: [] });
    r.gauge({ name: "kaiju_t_b", help: "x", labels: [] });
    expect(r.definitions().map((d) => d.name)).toEqual(["kaiju_t_a_total", "kaiju_t_b"]);
  });
});
