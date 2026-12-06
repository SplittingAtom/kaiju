import { afterEach, describe, expect, it } from "vitest";
import { RUN, THREAD, runStart, startHarness, until, type Harness } from "./testing/harness.js";

/**
 * A reconnect while a run is still starting (KOBE-911): from `run.start` until the run begins in
 * Pi's thread (Pi starting under gVisor, skills, the workspace pull) the run had no frames, so the
 * next `hello` did not list it, the server interrupted it (`not_resumed`, run.interrupted
 * `sandbox_lost`) and the agent went on to start it anyway. The run is the agent's from the moment
 * its `run.start` arrives: `hello` names it, and a server that no longer lists it gets it stopped.
 */
let h: Harness;
afterEach(async () => {
  expect(h.server.violations).toEqual([]);
  await h.close();
});

/** Pi takes 1.5 s to start (fake-pi.mjs "slow"): the run is still starting meanwhile. */
const SLOW_PI = { KAIJU_POLICY_EXTENSION: "/opt/kaiju/pi-extensions/kaiju-policy-slow/index.js" };

const helloOn = (connection: number) => () =>
  h.server.received.some((r) => r.connection === connection && r.frame.type === "hello");

describe("a reconnect while a run is still starting (KOBE-911)", () => {
  it("names the run in the next hello, and the run goes on on the new connection", async () => {
    h = await startHarness({ env: SLOW_PI });
    h.server.send({ v: 1, command_id: "start-1", ...runStart("say:Hello") } as never);
    await new Promise((r) => setTimeout(r, 200)); // the start is spawning Pi
    h.server.terminate();
    await until(helloOn(2));
    expect(h.server.frames("hello")[1]?.runs).toEqual([
      { run_id: RUN, thread_id: THREAD, last_seq: 0 },
    ]);
    await h.server.waitForOn(
      2,
      (f) => f.type === "pi.event" && f.run_id === RUN && f.event.type === "agent_settled",
      15_000,
    );
    const prompts = (await h.commandsLog()).filter((c) => c.type === "prompt");
    expect(prompts.map((c) => c.message)).toEqual(["say:Hello"]);
  }, 30_000);

  it("never prompts Pi with a starting run the server no longer lists", async () => {
    h = await startHarness({ env: SLOW_PI, server: { ackRuns: () => [] } });
    h.server.send({ v: 1, command_id: "start-1", ...runStart("say:Hello") } as never);
    await new Promise((r) => setTimeout(r, 200));
    h.server.terminate();
    await until(helloOn(2));
    // Pi is up by now (1.5 s); a start that had gone on would have prompted it.
    await new Promise((r) => setTimeout(r, 2_500));
    const prompts = (await h.commandsLog()).filter((c) => c.type === "prompt");
    expect(prompts).toEqual([]);
    const late = h.server.received.filter(
      (r) => r.connection >= 2 && "run_id" in r.frame && r.frame.run_id === RUN,
    );
    expect(late.map((r) => r.frame.type)).toEqual([]);
  }, 30_000);
});
