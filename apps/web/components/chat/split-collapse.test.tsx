// @vitest-environment happy-dom
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeKaiju } from "../../lib/chat/testing/fake-kaiju";
import { PREFERENCES_PATH } from "../../lib/shell/preferences";
import { isMacPlatform } from "../../lib/shell/shortcuts";
import { must } from "../../lib/testing/must";
import { openApp } from "./testing";
import { resetComposerFocusForTests } from "./use-composer-focus";

/**
 * Split conversations SC-C (KOBE-918): a pane collapses to a strip on the column's right edge with
 * the KOBE-913 glows and the other takes the column (ac-1); both collapsed are two stacked strips
 * on the window's right edge with open buttons, the artifact column takes the width (ac-2); the
 * rules with the artifact column's collapse, names, reduced motion (ac-3). happy-dom has no
 * cascade: this pins attributes and inline styles; app/edge-glow.test.ts pins the glow CSS.
 */
let fake: FakeKaiju;
const WAIT = { timeout: 10_000 };

beforeEach(() => {
  resetComposerFocusForTests();
  sessionStorage.clear();
  localStorage.clear();
  fake = new FakeKaiju();
  vi.stubGlobal("fetch", fake.fetch);
  Element.prototype.scrollIntoView = () => {};
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** The window is `px` wide for every media query the shell reads; `reduce`: reduced motion. */
function windowWidth(px: number, reduce = false) {
  vi.spyOn(window, "matchMedia").mockImplementation(
    (query) =>
      ({
        matches: query.includes("prefers-reduced-motion")
          ? reduce
          : Number(/width >= (\d+)px/.exec(query)?.[1] ?? Infinity) <= px,
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }) as unknown as MediaQueryList,
  );
}

const split = () => must(document.querySelector<HTMLElement>("[data-kaiju-split]"));
const paneBox = (which: "primary" | "secondary") =>
  must(document.querySelector<HTMLElement>(`[data-kaiju-split-pane="${which}"]`));
const pane = (which: "primary" | "secondary") =>
  must(document.querySelector<HTMLElement>(`[data-kaiju-pane="${which}"]`));
const body = (which: "primary" | "secondary") =>
  must(pane(which).querySelector<HTMLElement>("[data-kaiju-pane-body]"));
const stripOf = (which: "primary" | "secondary") =>
  pane(which).querySelector<HTMLElement>("[data-conversation-strip]");
const stripButton = (which: "primary" | "secondary") =>
  must(stripOf(which)?.querySelector<HTMLButtonElement>("button"));
const grid = () =>
  must(document.querySelector<HTMLElement>('[data-shell-region="artifact"]')?.parentElement);
const columnCollapsed = () => grid().hasAttribute("data-conversation-collapsed");
const artifactCollapsed = () => grid().hasAttribute("data-artifact-collapsed");
const puts = () => fake.requests.filter((r) => r.method === "PUT" && r.path === PREFERENCES_PATH);
const collapseButton = (which: "primary" | "secondary") =>
  within(pane(which)).queryByRole("button", { name: "Collapse this conversation" });

function twoThreads() {
  const a = fake.addThread("Quarterly report");
  const u = fake.addEntry(a, null, { role: "user", content: "hello from the report" });
  fake.addEntry(a, u, { role: "assistant", content: [{ type: "text", text: "done" }] });
  fake.addArtifact(a, { kind: "markdown", title: "Plan", versions: ["Plan body"] });
  const b = fake.addThread("Quick question");
  fake.addEntry(b, null, { role: "user", content: "hello from the question" });
  return { a, b };
}

async function openSplit() {
  const { a, b } = twoThreads();
  openApp(fake, undefined, undefined, `?thread=${a}&thread2=${b}`);
  await waitFor(() => within(pane("secondary")).getByText("hello from the question"), WAIT);
  await waitFor(() => within(pane("primary")).getByText("hello from the report"), WAIT);
  return { a, b };
}

async function openArtifact() {
  const list = await within(pane("primary")).findByRole(
    "navigation",
    { name: "Artifacts and files in this conversation" },
    WAIT,
  );
  await userEvent.setup().click(within(list).getByRole("button", { name: "Open artifact Plan" }));
  await screen.findByRole("tab", { name: "Plan", selected: true }, WAIT);
}

async function collapse(which: "primary" | "secondary") {
  await userEvent.setup().click(must(collapseButton(which)));
}

describe("one pane collapsed (ac-1)", { timeout: 30_000 }, () => {
  it("folds to a strip on the right; the other takes the column; saved; expands again", async () => {
    windowWidth(1200);
    await openSplit();
    expect(split().dataset.kaijuSplit).toBe("stacked");
    await collapse("primary");
    expect(split().dataset.kaijuSplitCollapsed).toBe("primary");
    // The strip sits at the right of the open pane, whatever the arrangement.
    expect(split().className).toContain("flex-row");
    expect(paneBox("primary").style.order).toBe("1");
    expect(paneBox("primary").style.flex).toBe("0 0 48px");
    expect(paneBox("secondary").style.flex).toBe("1 1 0px");
    expect(screen.queryByRole("separator", { name: "Resize the two conversations" })).toBeNull();
    // The pane stays mounted under its strip; the focus moved to the strip.
    expect(body("primary").hidden).toBe(true);
    expect(within(body("primary")).getByText("hello from the report")).toBeTruthy();
    expect(document.activeElement).toBe(stripButton("primary"));
    // No artifact column needed for one (SC-4); the column itself stays expanded.
    expect(columnCollapsed()).toBe(false);
    await waitFor(() => expect(puts()).toHaveLength(1), { timeout: 3000 });
    expect(puts()[0]?.body).toEqual({
      collapsed_columns: { wide: { conversation: false, pane: "primary" } },
    });
    await userEvent.setup().click(stripButton("primary"));
    expect(split().dataset.kaijuSplitCollapsed).toBeUndefined();
    expect(body("primary").hidden).toBe(false);
    expect(stripOf("primary")).toBeNull();
    expect(screen.getByRole("separator", { name: "Resize the two conversations" })).toBeTruthy();
  });

  it("applies the stored collapsed pane", async () => {
    windowWidth(1400);
    fake.preferences = { collapsed_columns: { wide: { pane: "secondary" } } };
    await openSplit();
    await waitFor(() => expect(split().dataset.kaijuSplitCollapsed).toBe("secondary"));
    expect(stripButton("secondary").getAttribute("aria-label")).toBe("Quick question collapsed");
  });

  it("a collapsed pane's strip glows green while its run goes", async () => {
    windowWidth(1200);
    const { b } = await openSplit();
    const input = await waitFor(() => {
      const box = within(pane("secondary")).getByLabelText("Message") as HTMLTextAreaElement;
      expect(box.disabled).toBe(false);
      return box;
    }, WAIT);
    await userEvent.setup().type(input, "go{Enter}");
    await waitFor(() => expect(fake.activeRun(b)).toBeDefined(), WAIT);
    await collapse("secondary");
    await waitFor(() =>
      expect(stripOf("secondary")?.getAttribute("data-kaiju-strip-glow")).toBe("running"),
    );
    expect(stripButton("secondary").getAttribute("aria-label")).toBe(
      "Quick question collapsed: the agent is working",
    );
    expect(stripButton("secondary").textContent).toContain("Running");
  });

  it("has no collapse of its own without a split", async () => {
    windowWidth(1200);
    const a = fake.addThread("Alone");
    fake.addEntry(a, null, { role: "user", content: "just one" });
    openApp(fake, a);
    await screen.findByText("just one", undefined, WAIT);
    expect(screen.queryByRole("button", { name: "Collapse this conversation" })).toBeNull();
  });
});

describe("both panes collapsed (ac-2)", { timeout: 30_000 }, () => {
  it("are two stacked strips with open buttons; the artifact column takes the width", async () => {
    windowWidth(1200);
    await openSplit();
    await openArtifact();
    await collapse("secondary");
    await collapse("primary");
    expect(columnCollapsed()).toBe(true);
    expect(split().dataset.kaijuSplitCollapsed).toBe("both");
    expect(split().className).toContain("flex-col");
    for (const which of ["primary", "secondary"] as const) {
      const button = stripButton(which);
      expect(button.getAttribute("aria-description")).toBe("Open this conversation");
      expect(button.getAttribute("aria-expanded")).toBe("false");
      expect(button.getAttribute("aria-controls")).toBe(body(which).id);
      expect(paneBox(which).style.flex).toBe("1 1 0px");
    }
    expect(stripButton("primary").getAttribute("aria-label")).toBe("Quarterly report collapsed");
    // Opening one leaves the other a strip beside it.
    await userEvent.setup().click(stripButton("secondary"));
    expect(columnCollapsed()).toBe(false);
    expect(split().dataset.kaijuSplitCollapsed).toBe("primary");
    await waitFor(() => expect(puts().length).toBeGreaterThan(0), { timeout: 3000 });
    expect(puts().at(-1)?.body).toEqual({
      collapsed_columns: { wide: { artifact: false, conversation: false, pane: "primary" } },
    });
  });

  it("needs an artifact column: without one the open pane cannot collapse too", async () => {
    windowWidth(1200);
    await openSplit();
    await collapse("primary");
    expect(collapseButton("secondary")).toBeNull();
  });
});

const MOD = () => (isMacPlatform() ? { metaKey: true } : { ctrlKey: true });

describe(
  "with the artifact column's collapse, and accessibility (ac-3)",
  { timeout: 30_000 },
  () => {
    it("collapsing the artifact column while both are collapsed opens the focused pane", async () => {
      windowWidth(1200);
      await openSplit();
      await openArtifact();
      await collapse("secondary");
      await collapse("primary");
      // The strip just collapsed holds the focus: its pane is the focused one.
      expect(document.activeElement).toBe(stripButton("primary"));
      fireEvent.keyDown(document.body, { key: "<", code: "Comma", shiftKey: true, ...MOD() });
      expect(artifactCollapsed()).toBe(true);
      expect(columnCollapsed()).toBe(false);
      expect(split().dataset.kaijuSplitCollapsed).toBe("secondary");
      expect(body("primary").hidden).toBe(false);
    });

    it("one pane collapsed while the artifact column is collapsed too", async () => {
      windowWidth(1200);
      await openSplit();
      await openArtifact();
      fireEvent.keyDown(document.body, { key: "<", code: "Comma", shiftKey: true, ...MOD() });
      expect(artifactCollapsed()).toBe(true);
      await collapse("secondary");
      expect(artifactCollapsed()).toBe(true);
      expect(split().dataset.kaijuSplitCollapsed).toBe("secondary");
      // Collapsing the last open pane expands the artifact column (never nothing to read).
      await collapse("primary");
      expect(artifactCollapsed()).toBe(false);
      expect(columnCollapsed()).toBe(true);
    });

    it("closing a pane leaves the other expanded", async () => {
      windowWidth(1200);
      await openSplit();
      await collapse("primary");
      await userEvent
        .setup()
        .click(within(pane("secondary")).getByRole("button", { name: "Close this pane" }));
      await waitFor(() =>
        expect(document.querySelector('[data-kaiju-pane="secondary"]')).toBeNull(),
      );
      expect(body("primary").hidden).toBe(false);
      expect(stripOf("primary")).toBeNull();
    });

    it("a split closed by the address forgets its collapsed pane: the next opens expanded", async () => {
      windowWidth(1200);
      const { a, b } = await openSplit();
      await collapse("primary");
      expect(split().dataset.kaijuSplitCollapsed).toBe("primary");
      const go = (search: string) =>
        act(() => {
          window.history.replaceState(null, "", `/${search}`);
          window.dispatchEvent(new PopStateEvent("popstate"));
        });
      go(`?thread=${a}`);
      await waitFor(() =>
        expect(document.querySelector('[data-kaiju-pane="secondary"]')).toBeNull(),
      );
      expect(body("primary").hidden).toBe(false);
      go(`?thread=${a}&thread2=${b}`);
      await waitFor(() => within(pane("secondary")).getByText("hello from the question"), WAIT);
      expect(split().dataset.kaijuSplitCollapsed).toBeUndefined();
      expect(stripOf("primary")).toBeNull();
      await waitFor(
        () =>
          expect(puts().at(-1)?.body).toEqual({
            collapsed_columns: { wide: { conversation: false } },
          }),
        { timeout: 3000 },
      );
    });

    it("a failed run's strip is red and steady from the start with reduced motion", async () => {
      windowWidth(1200, true);
      const { b } = await openSplit();
      const input = await waitFor(() => {
        const box = within(pane("secondary")).getByLabelText("Message") as HTMLTextAreaElement;
        expect(box.disabled).toBe(false);
        return box;
      }, WAIT);
      await userEvent.setup().type(input, "go{Enter}");
      await waitFor(() => expect(fake.activeRun(b)).toBeDefined(), WAIT);
      const runId = must(fake.activeRun(b)).run_id;
      await collapse("secondary");
      await waitFor(() => expect(fake.openStreams.some((s) => s.runId === runId)).toBe(true));
      fake.agent.fail(runId, "start_failed", "No sandbox.");
      await waitFor(() =>
        expect(stripOf("secondary")?.getAttribute("data-kaiju-strip-glow")).toBe("error"),
      );
      expect(stripOf("secondary")?.getAttribute("data-flash")).toBe("steady");
      expect(stripButton("secondary").getAttribute("aria-label")).toBe(
        "Quick question collapsed: the run failed",
      );
    });
  },
);
