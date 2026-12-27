import { randomUUID } from "node:crypto";
import type { NotebookExecuteFrame } from "@kaiju/protocol/sandbox-wire";
import { afterEach, describe, expect, it } from "vitest";
import { KernelManager } from "./notebook/manager.js";
import { fakeLauncher } from "./notebook/testing/fake-bridge.js";
import { RUN, THREAD, startHarness, until, type Harness } from "./testing/harness.js";

let h: Harness;
afterEach(async () => {
  expect(h.server.violations).toEqual([]);
  await h.close();
});

function kernels() {
  const { launch, control } = fakeLauncher();
  const manager = new KernelManager({
    launch,
    maxKernels: 2,
    idleMs: 60_000,
    log: () => undefined,
  });
  return { manager, control };
}

const execute = (code: string, commandId: string = randomUUID()): NotebookExecuteFrame => ({
  v: 1,
  type: "notebook.execute",
  command_id: commandId,
  thread_id: THREAD,
  run_id: RUN,
  exec_id: randomUUID(),
  code,
  timeout_ms: 10_000,
});

describe("thread kernels on the wire (KOBE-464)", () => {
  it("announces notebooks only with kernels", async () => {
    h = await startHarness();
    expect(h.server.frames("hello")[0]?.capabilities ?? []).not.toContain("notebooks");
    expect(h.server.frames("hello")[0]?.capabilities ?? []).not.toContain("notebook_start");
    await h.close();
    h = await startHarness({ kernels: kernels().manager });
    expect(h.server.frames("hello")[0]?.capabilities).toContain("notebooks");
    expect(h.server.frames("hello")[0]?.capabilities).toContain("notebook_start");
  });

  it("announces notebook_inspect with kernels and answers notebook.inspect (KOBE-803)", async () => {
    h = await startHarness();
    expect(h.server.frames("hello")[0]?.capabilities ?? []).not.toContain("notebook_inspect");
    h.server.send({ v: 1, type: "notebook.inspect", command_id: "cmd-i0", thread_id: THREAD });
    const refused = await h.server.waitFor(
      (f) => f.type === "command.result" && f.command_id === "cmd-i0",
    );
    expect(refused).toMatchObject({ ok: false, error: { code: "unknown_type" } });
    await h.close();
    const k = kernels();
    h = await startHarness({ kernels: k.manager });
    expect(h.server.frames("hello")[0]?.capabilities).toContain("notebook_inspect");
    h.server.send({ v: 1, type: "notebook.inspect", command_id: "cmd-i1", thread_id: THREAD });
    const none = await h.server.waitFor(
      (f) => f.type === "command.result" && f.command_id === "cmd-i1",
    );
    expect(none).toMatchObject({ ok: true, data: { status: "no_kernel" } });
    expect(k.control.launched).toEqual([]);
    h.server.send({ ...execute("print:x", "cmd-x1"), with_timing: true, with_variables: true });
    const ran = await h.server.waitFor(
      (f) => f.type === "command.result" && f.command_id === "cmd-x1",
    );
    expect(ran).toMatchObject({
      ok: true,
      data: { status: "ok", timing: { duration_ms: expect.any(Number) as number } },
    });
    // The snapshot after the run is kept by the agent, never sent with the result.
    expect((ran as { data?: object }).data).not.toHaveProperty("variables");
    h.server.send({
      v: 1,
      type: "notebook.inspect",
      command_id: "cmd-i2",
      thread_id: THREAD,
      timeout_ms: 2000,
      refresh: true,
    });
    const snap = await h.server.waitFor(
      (f) => f.type === "command.result" && f.command_id === "cmd-i2",
    );
    expect(snap).toMatchObject({
      ok: true,
      data: { status: "ok", stale: false, variables: [{ name: "x", type: "int", repr: "1" }] },
    });
  });

  it("announces notebook_complete with kernels and answers completion requests (KOBE-808)", async () => {
    h = await startHarness();
    expect(h.server.frames("hello")[0]?.capabilities ?? []).not.toContain("notebook_complete");
    await h.close();
    const k = kernels();
    h = await startHarness({ kernels: k.manager });
    expect(h.server.frames("hello")[0]?.capabilities).toContain("notebook_complete");
    const ask = async (commandId: string, extra: Record<string, unknown>) => {
      h.server.send({
        v: 1,
        type: "notebook.inspect",
        command_id: commandId,
        thread_id: THREAD,
        ...extra,
      });
      return h.server.waitFor((f) => f.type === "command.result" && f.command_id === commandId);
    };
    // No kernel: none is started for it.
    expect(await ask("cmd-c0", { op: "complete", code: "x.", cursor: 2 })).toMatchObject({
      ok: true,
      data: { status: "no_kernel" },
    });
    expect(k.control.launched).toEqual([]);
    h.server.send(execute("print:x", "cmd-x1"));
    await h.server.waitFor((f) => f.type === "command.result" && f.command_id === "cmd-x1");
    expect(await ask("cmd-c1", { op: "complete", code: "x.", cursor: 2 })).toMatchObject({
      ok: true,
      data: { status: "ok", op: "complete", matches: [{ text: "alpha" }, { text: "beta" }] },
    });
    expect(await ask("cmd-c2", { op: "doc", name: "x.f" })).toMatchObject({
      ok: true,
      data: { status: "ok", op: "doc", found: true, signature: "x.f(x)" },
    });
    expect(k.control.completed).toEqual([`${THREAD}:complete:x.`, `${THREAD}:doc:x.f`]);
    // Nothing ran in the kernel for them.
    expect(k.control.executed).toEqual([`${THREAD}:print:x`]);
  });

  it("streams an execution's outputs naming its command, then answers it", async () => {
    h = await startHarness({ kernels: kernels().manager });
    h.server.send(execute("result:42", "cmd-1"));
    const result = await h.server.waitFor(
      (f) => f.type === "command.result" && f.command_id === "cmd-1",
    );
    expect(result).toMatchObject({
      ok: true,
      data: { status: "ok", execution_count: 1, outputs: 1, truncated: false },
    });
    expect(h.server.frames("notebook.output")).toEqual([
      {
        v: 1,
        type: "notebook.output",
        command_id: "cmd-1",
        thread_id: THREAD,
        index: 0,
        output: {
          output_type: "execute_result",
          execution_count: 1,
          data: { "text/plain": "42" },
          metadata: {},
        },
      },
    ]);
  });

  it("interrupts and restarts on command", async () => {
    const k = kernels();
    h = await startHarness({ kernels: k.manager });
    h.server.send(execute("sleep", "cmd-run"));
    await until(() => k.control.launched.length === 1);
    await until(
      () => k.control.executed.some((e) => e.endsWith(":sleep")),
      5000,
      "the cell to run",
    );
    h.server.send({ v: 1, type: "notebook.interrupt", command_id: "cmd-int", thread_id: THREAD });
    await h.server.waitFor((f) => f.type === "command.result" && f.command_id === "cmd-int");
    const run = await h.server.waitFor(
      (f) => f.type === "command.result" && f.command_id === "cmd-run",
    );
    expect(run).toMatchObject({ ok: true, data: { status: "interrupted" } });
    h.server.send({ v: 1, type: "notebook.restart", command_id: "cmd-rs", thread_id: THREAD });
    const restarted = await h.server.waitFor(
      (f) => f.type === "command.result" && f.command_id === "cmd-rs",
    );
    expect(restarted).toMatchObject({ ok: true, data: { status: "restarted" } });
    expect(k.control.killed).toEqual([THREAD]);
  });

  it("starts the kernel on notebook.restart with op start, running nothing (KOBE-477)", async () => {
    const k = kernels();
    h = await startHarness({ kernels: k.manager });
    h.server.send({
      v: 1,
      type: "notebook.restart",
      command_id: "cmd-st",
      thread_id: THREAD,
      op: "start",
    });
    const started = await h.server.waitFor(
      (f) => f.type === "command.result" && f.command_id === "cmd-st",
    );
    expect(started).toMatchObject({ ok: true, data: { status: "idle" } });
    expect(k.control.launched).toEqual([THREAD]);
    expect(k.control.killed).toEqual([]);
    expect(h.server.frames("notebook.output")).toEqual([]);
  });

  it("refuses kernel commands without kernels", async () => {
    h = await startHarness();
    h.server.send(execute("print:x", "cmd-x"));
    const result = await h.server.waitFor(
      (f) => f.type === "command.result" && f.command_id === "cmd-x",
    );
    expect(result).toMatchObject({ ok: false, error: { code: "unknown_type" } });
  });

  it("stops every kernel when the agent stops", async () => {
    const k = kernels();
    h = await startHarness({ kernels: k.manager });
    h.server.send(execute("print:x", "cmd-1"));
    await h.server.waitFor((f) => f.type === "command.result" && f.command_id === "cmd-1");
    await h.agent.stop(1000);
    expect(k.control.killed).toEqual([THREAD]);
  });
});
