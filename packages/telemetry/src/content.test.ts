import { SpanStatusCode, trace, type Attributes } from "@opentelemetry/api";
import { InMemorySpanExporter } from "@opentelemetry/sdk-trace";
import { afterEach, describe, expect, it } from "vitest";
import { MAX_CAPTURED_CHARS, REDACTED, filterAttributes } from "./content.js";
import { initTelemetry, spanRelay, type Telemetry } from "./init.js";
import { withSpan } from "./spans.js";

const EMAIL = "alice@example.test";
const TOKEN = "tok_7f3a9c1e5b";

let telemetry: Telemetry | undefined;
afterEach(async () => {
  await telemetry?.shutdown();
  telemetry = undefined;
});

function start(captureContent: boolean, relayExporter?: InMemorySpanExporter) {
  const exporter = new InMemorySpanExporter();
  telemetry = initTelemetry(
    { enabled: true, endpoint: "http://x:4318", headers: {}, captureContent, serviceName: "t" },
    {
      exporter,
      ...(relayExporter ? { relayExporter } : {}),
      relayQueue: { maxQueue: 64, batchSize: 64, intervalMs: 60_000 },
    },
  );
  return exporter;
}

/** drizzle-orm's error for a failed query: the message holds the SQL and its parameters. */
class DrizzleQueryError extends Error {
  constructor(query: string, params: unknown[]) {
    super(`Failed query: ${query}\nparams: ${params.join(",")}`);
    this.name = "DrizzleQueryError";
  }
}

/** What better-auth 1.7's own tracer did on an adapter error (instrumentation/tracer.mjs). */
function failedAdapterQuery(): void {
  trace.getTracer("better-auth", "1.7.14").startActiveSpan("db findOne session", (span) => {
    const err = new DrizzleQueryError(
      'select "id" from "sessions" where "token" = $1 and "email" = $2',
      [TOKEN, EMAIL],
    );
    span.recordException(err);
    span.setStatus({ code: SpanStatusCode.ERROR, message: String(err.message) });
    span.end();
  });
}

describe("recorded exceptions and status messages (KOBE-859 review M1)", () => {
  it("keeps the exception type and redacts its message, stack and the status message", () => {
    const exporter = start(false);
    failedAdapterQuery();
    const [span] = exporter.getFinishedSpans();
    expect(span?.status).toEqual({ code: SpanStatusCode.ERROR, message: REDACTED });
    expect(span?.events).toHaveLength(1);
    expect(span?.events[0]?.name).toBe("exception");
    expect(span?.events[0]?.attributes).toEqual({
      "exception.type": "DrizzleQueryError",
      "exception.message": REDACTED,
      "exception.stacktrace": REDACTED,
    });
    const exported = JSON.stringify(exporter.getFinishedSpans());
    expect(exported).not.toContain(EMAIL);
    expect(exported).not.toContain(TOKEN);
    expect(exported).not.toContain("Failed query");
  });

  it("keeps the text, truncated, once capture is opted in", () => {
    const exporter = start(true);
    failedAdapterQuery();
    const [span] = exporter.getFinishedSpans();
    expect(span?.status.message).toContain(EMAIL);
    expect(span?.events[0]?.attributes?.["exception.message"]).toContain(TOKEN);
  });

  it("filters event and link attributes like span attributes", () => {
    const exporter = start(false);
    const linked = trace.getTracer("t").startSpan("linked");
    linked.end();
    trace.getTracer("t").startActiveSpan(
      "x",
      {
        links: [
          {
            context: linked.spanContext(),
            attributes: { "kaiju.message": EMAIL, "kaiju.run_id": "r" },
          },
        ],
      },
      (span) => {
        span.addEvent("note", { "gen_ai.prompt": EMAIL, "kaiju.outcome": "ok" });
        span.end();
      },
    );
    const span = exporter.getFinishedSpans().find((s) => s.name === "x");
    expect(span?.events[0]?.attributes).toEqual({ "kaiju.outcome": "ok" });
    expect(span?.links[0]?.attributes).toEqual({ "kaiju.run_id": "r" });
  });

  it("leaves a span without a status message untouched", async () => {
    const exporter = start(false);
    await withSpan("ok", {}, () => undefined);
    expect(exporter.getFinishedSpans()[0]?.status.message).toBeUndefined();
    expect(exporter.getFinishedSpans()[0]?.events).toEqual([]);
  });
});

describe("filterAttributes (KOBE-859 review L4)", () => {
  it("drops bytes, null and nested values, keeps homogeneous primitive arrays", () => {
    const attributes = {
      "kaiju.bytes": new Uint8Array([1, 2]),
      "kaiju.buffer": Buffer.from(EMAIL),
      "kaiju.null": null,
      "kaiju.nested": [["a"]],
      "kaiju.tags": ["a", "b"],
      "kaiju.count": 3,
    } as unknown as Attributes;
    expect(filterAttributes(attributes, true)).toEqual({
      "kaiju.tags": ["a", "b"],
      "kaiju.count": 3,
    });
  });

  it("truncates every string of an array under a content key when capture is on", () => {
    const long = "a".repeat(MAX_CAPTURED_CHARS * 2);
    const out = filterAttributes({ "gen_ai.prompt": [long, "short"] }, true);
    const [first, second] = out["gen_ai.prompt"] as string[];
    expect(first?.length).toBe(MAX_CAPTURED_CHARS + 1);
    expect(second).toBe("short");
  });

  it("drops a structured value on a relayed span", async () => {
    const relayed = new InMemorySpanExporter();
    start(false, relayed);
    spanRelay()?.offer([
      {
        name: "sandbox.tool",
        traceId: "0af7651916cd43dd8448eb211c80319c",
        spanId: "b7ad6b7169203331",
        parentSpanId: "00f067aa0ba902b7",
        startMs: 1_792_000_000_000,
        endMs: 1_792_000_000_010,
        error: false,
        attributes: { "kaiju.tool.outcome": "ok", "kaiju.details": { email: EMAIL } },
      },
    ]);
    await spanRelay()?.flush();
    expect(relayed.getFinishedSpans()[0]?.attributes).toEqual({ "kaiju.tool.outcome": "ok" });
  });
});
