import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { trace } from "@opentelemetry/api";
import { afterEach, describe, expect, it } from "vitest";
import { initTelemetry, spanRelay, type Telemetry } from "./init.js";
import { withSpan } from "./spans.js";

/**
 * The production path (KOBE-859): OTLP/HTTP exporter behind a batch processor on the SDK 3.x
 * `TracerProvider`, no test exporter injected. A local collector records what arrives.
 */
interface Received {
  readonly path: string;
  readonly headers: IncomingHttpHeaders;
  readonly body: OtlpBody;
}
interface OtlpAttribute {
  readonly key: string;
  readonly value: Record<string, unknown>;
}
interface OtlpBody {
  readonly resourceSpans: readonly {
    readonly resource: { readonly attributes: readonly OtlpAttribute[] };
    readonly scopeSpans: readonly {
      readonly spans: readonly { readonly name: string; readonly attributes: OtlpAttribute[] }[];
    }[];
  }[];
}

let server: Server | undefined;
let telemetry: Telemetry | undefined;
afterEach(async () => {
  await telemetry?.shutdown();
  telemetry = undefined;
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  server = undefined;
});

async function collector(): Promise<{ endpoint: string; received: Received[] }> {
  const received: Received[] = [];
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      received.push({
        path: req.url ?? "",
        headers: req.headers,
        body: JSON.parse(Buffer.concat(chunks).toString("utf8")) as OtlpBody,
      });
      res.writeHead(200, { "content-type": "application/json" }).end("{}");
    });
  });
  await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return { endpoint: `http://127.0.0.1:${port}`, received };
}

function attr(attributes: readonly OtlpAttribute[], key: string): unknown {
  const found = attributes.find((a) => a.key === key)?.value;
  return found ? Object.values(found)[0] : undefined;
}

describe("initTelemetry with the OTLP exporter (KOBE-859)", () => {
  it("batches spans to <endpoint>/v1/traces with the configured headers and service name", async () => {
    const { endpoint, received } = await collector();
    telemetry = initTelemetry({
      enabled: true,
      endpoint,
      headers: { authorization: "Bearer test-only" },
      captureContent: false,
      serviceName: "kaiju-test",
    });
    await withSpan(
      "kaiju.test",
      { attributes: { "kaiju.run_id": "run-1", "gen_ai.prompt": "secret prompt" } },
      () => undefined,
    );
    // Shutdown flushes the batch processor.
    await telemetry.shutdown();
    telemetry = undefined;

    expect(received).toHaveLength(1);
    const [req] = received;
    expect(req?.path).toBe("/v1/traces");
    expect(req?.headers.authorization).toBe("Bearer test-only");
    const resourceSpans = req?.body.resourceSpans[0];
    expect(attr(resourceSpans?.resource.attributes ?? [], "service.name")).toBe("kaiju-test");
    const span = resourceSpans?.scopeSpans[0]?.spans[0];
    expect(span?.name).toBe("kaiju.test");
    expect(attr(span?.attributes ?? [], "kaiju.run_id")).toBe("run-1");
    expect(JSON.stringify(req?.body)).not.toContain("secret prompt");
  });

  it("exports relayed spans under the sandbox agent's service name", async () => {
    const { endpoint, received } = await collector();
    telemetry = initTelemetry({
      enabled: true,
      endpoint,
      headers: {},
      captureContent: false,
      serviceName: "kaiju-server",
    });
    const relay = spanRelay();
    expect(relay).toBeDefined();
    relay?.offer([
      {
        name: "sandbox.tool",
        traceId: "0af7651916cd43dd8448eb211c80319c",
        spanId: "b7ad6b7169203331",
        parentSpanId: "00f067aa0ba902b7",
        startMs: Date.now() - 10,
        endMs: Date.now(),
        error: false,
        attributes: { "kaiju.tool.name": "python" },
      },
    ]);
    await relay?.flush();
    const relayed = received.find((r) =>
      r.body.resourceSpans.some(
        (rs) => attr(rs.resource.attributes, "service.name") === "kaiju-sandbox-agent",
      ),
    );
    expect(relayed?.body.resourceSpans[0]?.scopeSpans[0]?.spans[0]?.name).toBe("sandbox.tool");
  });

  it("unregisters the global provider on shutdown", async () => {
    const { endpoint } = await collector();
    telemetry = initTelemetry({
      enabled: true,
      endpoint,
      headers: {},
      captureContent: false,
      serviceName: "t",
    });
    expect(trace.getTracer("t").startSpan("x").isRecording()).toBe(true);
    await telemetry.shutdown();
    telemetry = undefined;
    expect(trace.getTracer("t").startSpan("x").isRecording()).toBe(false);
  });
});
