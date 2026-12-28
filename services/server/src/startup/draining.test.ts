import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../app.js";
import { isDraining, markDraining, resetDrainingForTests } from "./draining.js";

describe("draining (KOBE-1155)", () => {
  afterEach(() => resetDrainingForTests());

  it("turns /readyz not ready once shutdown starts, while /healthz stays up", async () => {
    const app = createApp();
    expect((await app.request("/readyz")).status).toBe(200);
    expect(isDraining()).toBe(false);
    markDraining();
    expect(isDraining()).toBe(true);
    const ready = await app.request("/readyz");
    expect(ready.status).toBe(503);
    expect(await ready.json()).toMatchObject({ status: "draining" });
    expect((await app.request("/healthz")).status).toBe(200);
  });
});
