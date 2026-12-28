// @vitest-environment jsdom
// jsdom, not happy-dom (KOBE-1063): axe on Radix menus reports false aria-hidden-focus in happy-dom.
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { readFileSync } from "node:fs";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fileTabId } from "../../lib/files/preview";
import { must } from "../../lib/testing/must";
import { IconActionProvider } from "../shell/icon-action";
import {
  CanvasTabStrip,
  artifactTabId,
  artifactTabpanelId,
  type CanvasTabView,
} from "./canvas-tab-strip";

/** KOBE-1132: the canvas's tabs as overlapping cards, one describe per decision (CT-1..CT-6). */
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const CSS = readFileSync("components/chat/canvas-tab-strip.module.css", "utf8");

const A = "6f3c1b70-1d6e-4f55-b0c4-0c5a8f4bb0a2";
const NOTES = fileTabId("docs/notes.md");
const PDF = fileTabId("docs/report.pdf");

function views(over: Partial<Record<string, Partial<CanvasTabView>>> = {}): CanvasTabView[] {
  return [
    { id: A, title: "Plan", kind: "html" as const },
    {
      id: NOTES,
      title: "notes.md",
      tooltip: "docs/notes.md",
      copy: { label: "Copy path", text: "/workspace/docs/notes.md" },
    },
    { id: PDF, title: "report.pdf", tooltip: "docs/report.pdf" },
  ].map((t) => ({ ...t, ...over[t.id] }));
}

/** The strip with its own open set, as the canvas holds it; `onClose` sees every close. */
function Harness({
  initial,
  start,
  onClose = () => true,
}: {
  readonly initial: CanvasTabView[];
  readonly start: string;
  readonly onClose?: (id: string) => boolean;
}) {
  const [tabs, setTabs] = useState(initial);
  const [active, setActive] = useState(start);
  return (
    <IconActionProvider>
      <div data-kaiju-chat>
        <CanvasTabStrip
          tabs={tabs}
          active={active}
          onSelect={setActive}
          onClose={(id) => {
            if (!onClose(id)) return;
            setTabs((prev) => {
              const index = prev.findIndex((t) => t.id === id);
              const next = prev.filter((t) => t.id !== id);
              setActive((cur) =>
                cur === id ? (next[Math.min(index, next.length - 1)]?.id ?? "") : cur,
              );
              return next;
            });
          }}
        />
        {tabs.map((t) => (
          <div
            key={t.id}
            role="tabpanel"
            id={artifactTabpanelId(t.id)}
            aria-labelledby={artifactTabId(t.id)}
            hidden={t.id !== active}
          />
        ))}
      </div>
    </IconActionProvider>
  );
}

const tabNames = () =>
  screen
    .queryAllByRole("tab")
    .map((t) => `${t.textContent}${t.getAttribute("aria-selected") === "true" ? "*" : ""}`);
const card = (name: string) =>
  must(
    screen
      .getByRole("tab", { name: new RegExp(`^${name}`) })
      .closest<HTMLElement>("[data-kaiju-tab-card]"),
  );

describe("CT-1 overlapping cards, the selected one in front", () => {
  it("marks the selected card and stacks it above its neighbours", () => {
    render(<Harness initial={views()} start={NOTES} />);
    expect(card("notes.md").hasAttribute("data-selected")).toBe(true);
    expect(card("Plan").hasAttribute("data-selected")).toBe(false);
    const z = (n: string) => Number(card(n).style.zIndex);
    expect(z("notes.md")).toBeGreaterThan(z("Plan"));
    expect(z("notes.md")).toBeGreaterThan(z("report.pdf"));
    // Each card sits slightly behind its left neighbour.
    expect(z("Plan")).toBeGreaterThan(z("report.pdf"));
  });

  it("raises the selected card ~2px, bold, joined to the content, with tokens only", () => {
    expect(CSS).toMatch(/\.card\[data-selected\]\s*\{[^}]*height:\s*calc\(1\.75rem \+ 2px\)/);
    expect(CSS).toMatch(/\.card\[data-selected\]\s*\{[^}]*font-weight:\s*600/);
    expect(CSS).toMatch(/\.card\[data-selected\]\s*\{[^}]*border-bottom-color:\s*transparent/);
    expect(CSS).toMatch(/\.card\[data-selected\]\s*\{[^}]*background:\s*var\(--card\)/);
    // No literal colours: every preset and scheme themes the cards.
    const code = CSS.replace(/\/\*[\s\S]*?\*\//g, "");
    expect(code).not.toMatch(/#[0-9a-f]{3,8}\b|\brgb\(|\boklch\(/i);
    expect(code).toMatch(/border:\s*1px solid var\(--border\)/);
  });
});

describe("CT-2 overflow", () => {
  it("overlaps tighter as tabs are added", () => {
    const many = Array.from({ length: 10 }, (_, i) => ({
      id: `${A.slice(0, -2)}${i}0`,
      title: `T${i}`,
    }));
    const { unmount } = render(<Harness initial={views().slice(0, 2)} start={A} />);
    const overlap = () =>
      parseFloat(must(screen.getByRole("tablist").style.getPropertyValue("--kaiju-tab-overlap")));
    const two = overlap();
    unmount();
    render(<Harness initial={many} start={must(many[0]).id} />);
    expect(overlap()).toBeGreaterThan(two);
  });

  it("offers '… N more' listing every tab when some are scrolled away, and keeps the selected in view", async () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this.getAttribute("role") === "tablist") return new DOMRect(0, 0, 200, 30);
      const i = [...(this.parentElement?.children ?? [])].indexOf(this);
      return this.hasAttribute("data-kaiju-tab-card")
        ? new DOMRect(i * 120, 0, 120, 30)
        : new DOMRect();
    });
    const user = userEvent.setup();
    render(<Harness initial={views()} start={A} />);
    const more = await screen.findByRole("button", { name: "… 2 more tabs" });
    await user.click(more);
    // KOBE-1151: the menu has its own name, not its trigger's (Radix labels it by the trigger).
    const menu = await screen.findByRole("menu", { name: "All open tabs" });
    const items = within(menu).getAllByRole("menuitemradio");
    expect(items.map((i) => i.textContent)).toEqual(["Plan", "notes.md", "report.pdf"]);
    expect(items[0]?.getAttribute("aria-checked")).toBe("true");
    await user.click(within(menu).getByRole("menuitemradio", { name: "report.pdf" }));
    expect(tabNames()).toEqual(["Plan", "notes.md", "report.pdf*"]);
  });

  it("scrolls the selected card into view", () => {
    render(<Harness initial={views()} start={A} />);
    const list = screen.getByRole("tablist");
    Object.defineProperty(list, "clientWidth", { value: 200, configurable: true });
    Object.defineProperty(list, "scrollLeft", { value: 0, writable: true, configurable: true });
    const pdf = card("report.pdf");
    Object.defineProperty(pdf, "offsetLeft", { value: 300, configurable: true });
    Object.defineProperty(pdf, "offsetWidth", { value: 120, configurable: true });
    fireEvent.click(screen.getByRole("tab", { name: "report.pdf" }));
    expect(list.scrollLeft).toBe(220);
  });
});

describe("CT-3 kind icon and tooltip", () => {
  it("shows the kind's icon before the title, the full path as the tooltip", async () => {
    render(<Harness initial={views()} start={A} />);
    expect(card("Plan").querySelector("[data-tab-kind]")?.getAttribute("data-tab-kind")).toBe(
      "html",
    );
    expect(card("notes.md").querySelector("[data-tab-kind]")?.getAttribute("data-tab-kind")).toBe(
      "markdown",
    );
    expect(card("report.pdf").querySelector("[data-tab-kind]")?.getAttribute("data-tab-kind")).toBe(
      "pdf",
    );
    act(() => screen.getByRole("tab", { name: "report.pdf" }).focus());
    expect((await screen.findByRole("tooltip")).textContent).toBe("docs/report.pdf");
  });
});

describe("CT-4 close", () => {
  it("shows the close icon on hover, focus and the selected card; touch keeps only the selected", () => {
    expect(CSS).toMatch(
      /\.card:hover \.close,\s*\.card:focus-within \.close,\s*\.card\[data-selected\] \.close/,
    );
    expect(CSS).toMatch(
      /@media \(pointer: coarse\)\s*\{\s*\.card:not\(\[data-selected\]\):not\(\[data-dirty\]\) \.close\s*\{\s*display: none/,
    );
  });

  it("names an unsaved tab 'unsaved' and shows its dot; closing still asks (the caller's confirm)", async () => {
    const asked: string[] = [];
    const user = userEvent.setup();
    render(
      <Harness
        initial={views({ [NOTES]: { dirty: true } })}
        start={A}
        onClose={(id) => {
          asked.push(id);
          return false;
        }}
      />,
    );
    expect(screen.getByRole("tab", { name: "notes.md, unsaved" })).toBeTruthy();
    expect(card("notes.md").hasAttribute("data-dirty")).toBe(true);
    expect(card("notes.md").querySelector("[data-unsaved-dot]")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Close notes.md" }));
    expect(asked).toEqual([NOTES]);
    expect(tabNames()).toHaveLength(3);
  });

  it("closes on middle-click and on Delete, keeping one tab stop", async () => {
    const user = userEvent.setup();
    render(<Harness initial={views()} start={NOTES} />);
    expect(screen.getAllByRole("tab").map((t) => t.tabIndex)).toEqual([-1, 0, -1]);
    for (const b of screen.getAllByRole("button", { name: /^Close / })) expect(b.tabIndex).toBe(-1);
    fireEvent(card("Plan"), new MouseEvent("auxclick", { bubbles: true, button: 1 }));
    expect(tabNames()).toEqual(["notes.md*", "report.pdf"]);
    screen.getByRole("tab", { name: "notes.md" }).focus();
    await user.keyboard("{End}");
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "report.pdf" }));
    await user.keyboard("{Delete}");
    expect(tabNames()).toEqual(["notes.md*"]);
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "notes.md" }));
  });
});

describe("CT-5 motion", () => {
  it("is short and subtle, and off under reduced motion", () => {
    expect(CSS).toMatch(/transition:\s*height 120ms ease-out/);
    expect(CSS).toMatch(
      /@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.card\s*\{\s*transition: none/,
    );
  });

  it("slides neighbours into a closed tab's gap, unless motion is reduced", () => {
    const animate = vi.fn();
    Object.defineProperty(HTMLElement.prototype, "animate", { value: animate, configurable: true });
    const lefts: Record<string, number> = { Plan: 0, "notes.md": 100, "report.pdf": 200 };
    const left = vi.spyOn(HTMLElement.prototype, "offsetLeft", "get").mockImplementation(function (
      this: HTMLElement,
    ) {
      const name = this.querySelector('[role="tab"]')?.textContent ?? "";
      return lefts[name] ?? 0;
    });
    const media = (reduce: boolean) =>
      Object.defineProperty(window, "matchMedia", {
        configurable: true,
        value: (q: string) => ({ matches: reduce && q.includes("reduce") }) as MediaQueryList,
      });
    media(false);
    render(<Harness initial={views()} start={A} />);
    lefts["notes.md"] = 0;
    lefts["report.pdf"] = 100;
    fireEvent.click(screen.getByRole("button", { name: "Close Plan" }));
    expect(animate).toHaveBeenCalledTimes(2);
    cleanup();
    animate.mockClear();
    media(true);
    lefts["notes.md"] = 100;
    lefts["report.pdf"] = 200;
    render(<Harness initial={views()} start={A} />);
    lefts["notes.md"] = 0;
    lefts["report.pdf"] = 100;
    fireEvent.click(screen.getByRole("button", { name: "Close Plan" }));
    expect(animate).not.toHaveBeenCalled();
    left.mockRestore();
    delete (HTMLElement.prototype as { animate?: unknown }).animate;
    delete (window as { matchMedia?: unknown }).matchMedia;
  });
});

describe("CT-6 tab menu", () => {
  async function menuOf(name: string) {
    fireEvent.contextMenu(screen.getByRole("tab", { name }));
    return screen.findByRole("menu");
  }

  it("Close others and Close to the right; refocuses the selected tab", async () => {
    const user = userEvent.setup();
    render(<Harness initial={views()} start={A} />);
    let menu = await menuOf("Plan");
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((i) => i.textContent),
    ).toEqual(["Close", "Close others", "Close to the right"]);
    await user.click(within(menu).getByRole("menuitem", { name: "Close to the right" }));
    expect(tabNames()).toEqual(["Plan*"]);
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Plan" }));
    cleanup();

    render(<Harness initial={views()} start={A} />);
    menu = await menuOf("notes.md");
    await user.click(within(menu).getByRole("menuitem", { name: "Close others" }));
    expect(tabNames()).toEqual(["notes.md*"]);
  });

  it("copies a file's path; the last tab has no Close to the right; Shift+F10 opens it", async () => {
    const user = userEvent.setup();
    // After setup: user-event installs its own clipboard.
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    render(<Harness initial={views()} start={NOTES} />);
    screen.getByRole("tab", { name: "notes.md" }).focus();
    await user.keyboard("{Shift>}{F10}{/Shift}");
    const menu = await screen.findByRole("menu");
    await user.click(within(menu).getByRole("menuitem", { name: "Copy path" }));
    expect(writeText).toHaveBeenCalledWith("/workspace/docs/notes.md");
    expect(await screen.findByText("Copied the path of notes.md.")).toBeTruthy();

    const last = await menuOf("report.pdf");
    const right = within(last).getByRole("menuitem", { name: "Close to the right" });
    expect(right.getAttribute("aria-disabled")).toBe("true");
    expect(within(last).queryByRole("menuitem", { name: /^Copy/ })).toBeNull();
  });
});

describe("accessibility (ac-2)", () => {
  it("has no axe violations, with an unsaved tab and with the tab menu open", async () => {
    const run = async () => {
      const result = await axe.run(document.body, {
        runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
        rules: {
          "color-contrast": { enabled: false },
          // Each card's close icon is a button inside the tablist, as since KOBE-200 (out of the
          // tab order; Delete and the tab menu close from the keyboard). Unchanged by KOBE-1132.
          "aria-required-children": { enabled: false },
        },
      });
      expect(
        result.violations.map(
          (v) => `${v.id}: ${v.help} ${v.nodes.map((n) => n.failureSummary).join(" / ")}`,
        ),
      ).toEqual([]);
    };
    render(<Harness initial={views({ [NOTES]: { dirty: true } })} start={A} />);
    expect(screen.getByRole("tablist", { name: "Open artifacts" })).toBeTruthy();
    await run();
    fireEvent.contextMenu(screen.getByRole("tab", { name: "Plan" }));
    await screen.findByRole("menu");
    await run();
  });
});
