import { describe, expect, it } from "vitest";
import {
  ALLOWED_LABELS,
  assertLabelNames,
  assertMetricName,
  labelValue,
  teamLabelValue,
} from "./naming.js";

describe("metric names (KOBE-854)", () => {
  it("accepts kaiju_ names with the unit or _total suffix their kind needs", () => {
    expect(() => assertMetricName("counter", "kaiju_runs_started_total")).not.toThrow();
    expect(() => assertMetricName("histogram", "kaiju_run_duration_seconds")).not.toThrow();
    expect(() => assertMetricName("histogram", "kaiju_model_call_latency")).toThrow(/unit/);
    expect(() => assertMetricName("gauge", "kaiju_sandboxes_awake")).not.toThrow();
    expect(() => assertMetricName("gauge", "kaiju_build_info")).not.toThrow();
  });

  it("rejects names without the prefix, in the wrong case or without _total on a counter", () => {
    expect(() => assertMetricName("counter", "runs_started_total")).toThrow(/kaiju_/);
    expect(() => assertMetricName("counter", "kaiju_Runs_total")).toThrow();
    expect(() => assertMetricName("counter", "kaiju_runs_started")).toThrow(/_total/);
    expect(() => assertMetricName("gauge", "kaiju_awake_total")).toThrow(/_total/);
  });
});

describe("label names (KOBE-854 ac-1: low cardinality, no personal data)", () => {
  it.each([
    "user",
    "user_id",
    "userId",
    "thread",
    "thread_id",
    "prompt",
    "email",
    "message",
    "content",
    "text",
    "query",
    "url",
    "path",
    "ip",
    "session_id",
    "run_id",
    "sandbox_id",
    "token",
    "name",
    "title",
  ])("rejects %s", (label) => {
    expect(() => assertLabelNames("kaiju_x_total", [label])).toThrow(/label/);
  });

  it.each(["job", "service", "instance", "namespace", "pod", "endpoint", "le"])(
    "rejects %s, a Prometheus target label",
    (label) => {
      expect(() => assertLabelNames("kaiju_x_total", [label])).toThrow(/target label/);
    },
  );

  it("rejects a label outside the allowlist, a duplicate, and team (added by the helper)", () => {
    expect(() => assertLabelNames("kaiju_x_total", ["colour"])).toThrow(/allowlist/);
    expect(() => assertLabelNames("kaiju_x_total", ["outcome", "outcome"])).toThrow(/twice/);
    expect(() => assertLabelNames("kaiju_x_total", ["team"])).toThrow(/team/);
  });

  it("accepts the allowlist", () => {
    expect(() => assertLabelNames("kaiju_x_total", ["route", "method", "status"])).not.toThrow();
    for (const l of ALLOWED_LABELS) {
      if (l !== "team") expect(() => assertLabelNames("kaiju_x_total", [l])).not.toThrow();
    }
  });

  it("no allowlisted label looks like a personal or free-text field", () => {
    const denied = /user|thread|prompt|mail|message|content|text|query|url|path|session|title/;
    for (const l of ALLOWED_LABELS) expect(l).not.toMatch(denied);
  });
});

describe("label values", () => {
  it("keeps identifiers, route templates and model ids", () => {
    expect(labelValue("/v1/threads/:id")).toBe("/v1/threads/:id");
    expect(labelValue("openai/gpt-5.1-mini")).toBe("openai/gpt-5.1-mini");
    expect(labelValue(200)).toBe("200");
    expect(labelValue(true)).toBe("true");
  });

  it("replaces free text and overlong values", () => {
    expect(labelValue("hello world, my email is a@b.c")).toBe("invalid");
    expect(labelValue("x".repeat(129))).toBe("invalid");
    expect(labelValue("")).toBe("none");
    expect(labelValue(undefined)).toBe("none");
  });

  it("takes a team only as an opaque uuid", () => {
    expect(teamLabelValue("0f8fad5b-d9cb-469f-a165-70867728950e")).toBe(
      "0f8fad5b-d9cb-469f-a165-70867728950e",
    );
    expect(teamLabelValue("Team One")).toBeUndefined();
  });
});
