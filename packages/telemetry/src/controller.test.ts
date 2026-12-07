import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { trace } from "@opentelemetry/api";
import { afterEach, describe, expect, it } from "vitest";
import type { TelemetryConfig } from "./config.js";
import { createTelemetryController, type TelemetryController } from "./controller.js";
import { telemetryState } from "./state.js";
import { withSpan } from "./spans.js";

let server: Server | undefined;
let controller: TelemetryController | undefined;
afterEach(async () => {
  await controller?.shutdown();
  controller = undefined;
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  server = undefined;
});

interface Received {
  readonly headers: IncomingHttpHeaders;
  readonly body: string;
}

async function collector(): Promise<{ endpoint: string; received: Received[] }> {
  const received: Received[] = [];
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      received.push({ headers: req.headers, body: Buffer.concat(chunks).toString("utf8") });
      res.writeHead(200, { "content-type": "application/json" }).end("{}");
    });
  });
  await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return { endpoint: `http://127.0.0.1:${port}`, received };
}

const OFF: TelemetryConfig = {
  enabled: false,
  headers: {},
  captureContent: false,
  serviceName: "kaiju-test",
};

describe("createTelemetryController (KOBE-643: reload without a restart)", () => {
  it("starts, switches endpoint and headers, and stops exporting when disabled", async () => {
    const { endpoint, received } = await collector();
    controller = createTelemetryController(OFF);
    expect(telemetryState().enabled).toBe(false);
    expect(trace.getTracer("t").startSpan("x").isRecording()).toBe(false);

    const on: TelemetryConfig = { ...OFF, enabled: true, endpoint, headers: { a: "one" } };
    await expect(controller.apply(on)).resolves.toBe(true);
    expect(telemetryState().enabled).toBe(true);
    await withSpan("kaiju.first", {}, () => undefined);

    // The same configuration again changes nothing (no flush, no new provider).
    await expect(controller.apply({ ...on, headers: { a: "one" } })).resolves.toBe(false);

    await expect(controller.apply({ ...on, headers: { a: "two" } })).resolves.toBe(true);
    // The old provider flushed its span with the old header on the switch.
    expect(received.map((r) => r.headers.a)).toEqual(["one"]);
    expect(received[0]?.body).toContain("kaiju.first");
    await withSpan("kaiju.second", {}, () => undefined);

    await expect(controller.apply(OFF)).resolves.toBe(true);
    expect(telemetryState().enabled).toBe(false);
    expect(received.map((r) => r.headers.a)).toEqual(["one", "two"]);
    await withSpan("kaiju.third", {}, () => undefined);
    expect(received).toHaveLength(2);
    expect(controller.current().enabled).toBe(false);
  });

  it("applies capture content as part of the configuration", async () => {
    const { endpoint } = await collector();
    controller = createTelemetryController({ ...OFF, enabled: true, endpoint });
    expect(telemetryState().captureContent).toBe(false);
    await controller.apply({ ...OFF, enabled: true, endpoint, captureContent: true });
    expect(telemetryState()).toEqual({ enabled: true, captureContent: true });
  });

  it("drops content from spans still queued when capture is switched off", async () => {
    const { endpoint, received } = await collector();
    controller = createTelemetryController({
      ...OFF,
      enabled: true,
      endpoint,
      captureContent: true,
    });
    await withSpan(
      "kaiju.queued",
      { attributes: { "kaiju.tool.input": "queued secret input" } },
      () => undefined,
    );
    await controller.apply({ ...OFF, enabled: true, endpoint, captureContent: false });
    expect(received.map((r) => r.body).join("")).toContain("kaiju.queued");
    expect(received.map((r) => r.body).join("")).not.toContain("queued secret input");
  });

  it("serializes concurrent changes: the last one wins", async () => {
    const { endpoint } = await collector();
    controller = createTelemetryController(OFF);
    const a = controller.apply({ ...OFF, enabled: true, endpoint });
    const b = controller.apply(OFF);
    await Promise.all([a, b]);
    expect(telemetryState().enabled).toBe(false);
    expect(controller.current().enabled).toBe(false);
  });
});
