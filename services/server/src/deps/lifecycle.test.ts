import { afterEach, describe, expect, it, vi } from "vitest";
import { UserLifecycle, type LifecycleEvent, type LifecycleHook } from "../users/lifecycle.js";
import { createLifecycleParts } from "./lifecycle.js";

// KOBE-1109: the lifecycle steps moved out of createServerDeps; their order is behaviour
// (schedules stop while the sandbox still answers; sandboxes are destroyed last).
describe("createLifecycleParts", () => {
  afterEach(() => vi.restoreAllMocks());

  function build() {
    const registered: { event: LifecycleEvent; hook: LifecycleHook }[] = [];
    const on = UserLifecycle.prototype.on;
    vi.spyOn(UserLifecycle.prototype, "on").mockImplementation(function (
      this: UserLifecycle,
      event,
      hook,
    ) {
      registered.push({ event, hook });
      on.call(this, event, hook);
    });
    const revalidateUser = vi.fn(async () => {});
    const parts = createLifecycleParts(
      {
        mailer: {} as never,
        publicUrl: "https://kaiju.example/path",
      },
      {
        db: {} as never,
        runs: {} as never,
        projectMounts: {} as never,
        sandboxWire: { revalidateUser } as never,
      },
    );
    return { parts, registered, revalidateUser };
  }

  it("registers deactivation and reactivation steps in their original order", () => {
    const { registered } = build();
    const names = (event: LifecycleEvent) =>
      registered.filter((r) => r.event === event).map((r) => r.hook.name);
    expect(names("deactivated")).toEqual([
      "schedules",
      "thread-shares",
      "projects",
      "sandbox-wire",
      "workspace-changes",
      "connector-grants",
      "catalog-maintainers",
      "sandbox-offboarding",
    ]);
    expect(names("reactivated")).toEqual([
      "connector-grants",
      "catalog-maintainers",
      "sandbox-offboarding-reopen",
    ]);
  });

  it("returns the lifecycle the steps were registered on, with offboarding and rebuild", async () => {
    const { parts, revalidateUser } = build();
    expect(parts.lifecycle).toBeInstanceOf(UserLifecycle);
    expect(typeof parts.offboarding.offboardUser).toBe("function");
    expect(parts.workspaceRebuild).toBeDefined();
    expect(parts.teamHibernator).toBeDefined();
    // The sandbox-wire step revalidates the user's connections on the wire it was given.
    const failed = await parts.lifecycle.emit("deactivated", "u1").catch(() => []);
    expect(Array.isArray(failed)).toBe(true);
    expect(revalidateUser).toHaveBeenCalledWith("u1");
  });
});
