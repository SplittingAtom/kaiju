// @vitest-environment happy-dom
import { act, cleanup, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SettleGate, opensAtTarget, useSettleReport } from "./settle-gate";

/** A part that loads on its own: ready when the test says so. */
let finish: Record<string, () => void> = {};
function Part({ name }: { readonly name: string }) {
  const [ready, setReady] = useState(false);
  finish[name] = () => setReady(true);
  useSettleReport(ready);
  return <p>{ready ? `${name} loaded` : `${name} loading`}</p>;
}

const done = (name: string) => {
  const fn = finish[name];
  if (!fn) throw new Error(`no part ${name}`);
  fn();
};
const shown = (text: string) => screen.getByText(text).closest("[hidden]") === null;
const frame = () => act(async () => void (await new Promise((r) => setTimeout(r, 20))));

describe("SettleGate (KOBE-1081)", () => {
  beforeEach(() => {
    finish = {};
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    window.history.replaceState(null, "", "/");
  });

  it("keeps the page hidden behind a status line until every part has its first answer", async () => {
    render(
      <SettleGate>
        <Part name="a" />
        <Part name="b" />
      </SettleGate>,
    );
    expect(screen.getByRole("status").textContent).toBe("Loading…");
    expect(shown("a loading")).toBe(false);
    act(() => done("a"));
    await frame();
    expect(shown("a loaded")).toBe(false);
    act(() => done("b"));
    await frame();
    expect(shown("a loaded")).toBe(true);
    expect(shown("b loaded")).toBe(true);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("waits for a part that mounts when another finishes", async () => {
    function Chain() {
      const [ready, setReady] = useState(false);
      finish["first"] = () => setReady(true);
      useSettleReport(ready);
      return ready ? <Part name="second" /> : null;
    }
    render(
      <SettleGate>
        <Chain />
      </SettleGate>,
    );
    act(() => done("first"));
    await frame();
    expect(shown("second loading")).toBe(false);
    act(() => done("second"));
    await frame();
    expect(shown("second loaded")).toBe(true);
  });

  it("shows at once when nothing reports, and after the cap when a part is slow", async () => {
    const { unmount } = render(
      <SettleGate>
        <p>static</p>
      </SettleGate>,
    );
    await frame();
    expect(shown("static")).toBe(true);
    unmount();
    vi.useFakeTimers();
    render(
      <SettleGate maxWaitMs={500}>
        <Part name="slow" />
      </SettleGate>,
    );
    expect(shown("slow loading")).toBe(false);
    act(() => void vi.advanceTimersByTime(500));
    expect(shown("slow loading")).toBe(true);
  });

  it("shows at once when the address points into the page, or when told to", () => {
    window.history.replaceState(null, "", "/me/memory?proposal=1");
    const { unmount } = render(
      <SettleGate>
        <Part name="linked" />
      </SettleGate>,
    );
    expect(shown("linked loading")).toBe(true);
    unmount();
    window.history.replaceState(null, "", "/");
    render(
      <SettleGate skip>
        <Part name="skipped" />
      </SettleGate>,
    );
    expect(shown("skipped loading")).toBe(true);
  });

  it("reads a query or a fragment as a target, a bare path as none", () => {
    expect(opensAtTarget({ search: "", hash: "" })).toBe(false);
    expect(opensAtTarget({ search: "?", hash: "#" })).toBe(false);
    expect(opensAtTarget({ search: "?tab=notes", hash: "" })).toBe(true);
    expect(opensAtTarget({ search: "", hash: "#team-1" })).toBe(true);
  });

  it("does nothing outside a gate", () => {
    render(<Part name="free" />);
    expect(shown("free loading")).toBe(true);
  });
});
