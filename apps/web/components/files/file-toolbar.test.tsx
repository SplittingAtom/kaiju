// @vitest-environment happy-dom
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import {
  CodeIcon,
  EyeIcon,
  HistoryIcon,
  MonitorIcon,
  SaveIcon,
  SmartphoneIcon,
} from "lucide-react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FOLD, type ToolGroup } from "../../lib/files/toolbar";
import { FileToolbar } from "./file-toolbar";
import { useHostedTools, useToolbarSlot } from "./toolbar-slot";

/**
 * KOBE-970: the one-row file toolbar. happy-dom lays nothing out, so the row's width and each
 * tool's (28 px) are given here.
 */
let rowWidth = 0;
const rect = (width: number) => ({
  width,
  height: 28,
  x: 0,
  y: 0,
  top: 0,
  left: 0,
  right: width,
  bottom: 28,
  toJSON: () => ({}),
});

beforeEach(() => {
  rowWidth = 0;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    if (this.hasAttribute("data-kaiju-file-toolbar")) return rect(rowWidth) as DOMRect;
    if (this.hasAttribute("data-measure-id")) return rect(28) as DOMRect;
    return rect(0) as DOMRect;
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function groups(over: { save?: () => void; history?: () => void; dirty?: boolean } = {}) {
  return function Harness() {
    const [mode, setMode] = useState("rendered");
    const [width, setWidth] = useState("desktop");
    const all: ToolGroup[] = [
      {
        id: "file",
        tools: [
          {
            id: "save",
            label: "Save",
            icon: SaveIcon,
            shortcut: "Mod+S",
            dot: over.dirty,
            onSelect: over.save ?? vi.fn(),
          },
          {
            id: "history",
            label: "History",
            icon: HistoryIcon,
            fold: FOLD.history,
            onSelect: over.history ?? vi.fn(),
          },
          {
            id: "run",
            label: "Run",
            icon: SaveIcon,
            fold: FOLD.run,
            disabled: true,
            reason: "Send a message first.",
            onSelect: vi.fn(),
          },
        ],
      },
      {
        id: "view",
        tools: [
          {
            kind: "segmented",
            id: "view",
            label: "View",
            value: mode,
            options: [
              { value: "rendered", label: "Rendered", icon: EyeIcon },
              { value: "raw", label: "Raw", icon: CodeIcon },
            ],
            onChoose: setMode,
          },
        ],
      },
      {
        id: "preview",
        tools: [
          {
            kind: "choice",
            id: "width",
            label: "Width",
            face: "icon",
            fold: FOLD.preview,
            value: width,
            options: [
              { value: "phone", label: "Phone", icon: SmartphoneIcon },
              { value: "desktop", label: "Desktop", icon: MonitorIcon },
            ],
            onChoose: setWidth,
          },
        ],
      },
    ];
    return (
      <>
        <FileToolbar label="page.html tools" groups={all} status={<span>Kernel idle</span>} />
        <p>{`mode: ${mode}; width: ${width}`}</p>
      </>
    );
  };
}

const toolbar = () => screen.getByRole("toolbar", { name: "page.html tools" });

describe("the file toolbar (KOBE-970)", () => {
  it("is one row of named icon buttons, a view switch, a dropdown and status", () => {
    const Harness = groups();
    render(<Harness />);
    const bar = toolbar();
    for (const name of ["Save", "History", "Run", "Rendered", "Raw", "Width: Desktop"]) {
      expect(within(bar).getByRole("button", { name })).toBeTruthy();
    }
    expect(within(bar).getByText("Kernel idle")).toBeTruthy();
    expect(within(bar).queryByRole("button", { name: "More file actions" })).toBeNull();
    // Icon-only (TB-1): no visible text in the buttons.
    expect(within(bar).getByRole("button", { name: "Save" }).textContent).toBe("");
  });

  it("shows the name and shortcut in a tooltip, and an unsaved dot on Save", async () => {
    const Harness = groups({ dirty: true });
    render(<Harness />);
    const save = within(toolbar()).getByRole("button", { name: "Save" });
    expect(save.getAttribute("aria-keyshortcuts")).toBe("Control+S Meta+S");
    expect(save.querySelector("[data-kaiju-unsaved]")).not.toBeNull();
    act(() => save.focus());
    const tip = await screen.findByRole("tooltip");
    expect(tip.textContent).toContain("Save");
    expect(tip.textContent).toContain("Ctrl+S");
  });

  it("a disabled tool stays focusable, says why, and does nothing", async () => {
    const Harness = groups();
    render(<Harness />);
    const run = within(toolbar()).getByRole("button", { name: "Run" });
    expect(run.getAttribute("aria-disabled")).toBe("true");
    expect(run.hasAttribute("disabled")).toBe(false);
    const describedBy = run.getAttribute("aria-describedby") ?? "";
    expect(document.getElementById(describedBy)?.textContent).toBe("Send a message first.");
  });

  it("the view switch is two pressed-state buttons", async () => {
    const Harness = groups();
    render(<Harness />);
    const user = userEvent.setup();
    const raw = within(toolbar()).getByRole("button", { name: "Raw" });
    expect(raw.getAttribute("aria-pressed")).toBe("false");
    await user.click(raw);
    expect(raw.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText(/mode: raw/)).toBeTruthy();
  });

  it("the width dropdown picks an option", async () => {
    const Harness = groups();
    render(<Harness />);
    const user = userEvent.setup();
    await user.click(within(toolbar()).getByRole("button", { name: "Width: Desktop" }));
    await user.click(await screen.findByRole("menuitemradio", { name: "Phone" }));
    expect(screen.getByText(/width: phone/)).toBeTruthy();
  });

  it("is one Tab stop; arrows, Home and End move between the controls", async () => {
    const Harness = groups();
    render(<Harness />);
    const user = userEvent.setup();
    const bar = toolbar();
    const zero = [...bar.querySelectorAll("[tabindex='0']")];
    expect(zero).toHaveLength(1);
    await user.tab();
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Save");
    await user.keyboard("{ArrowRight}");
    expect(document.activeElement?.getAttribute("aria-label")).toBe("History");
    await user.keyboard("{End}");
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Width: Desktop");
    await user.keyboard("{ArrowRight}");
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Save");
    await user.keyboard("{ArrowLeft}");
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Width: Desktop");
    await user.keyboard("{Home}");
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Save");
    expect([...bar.querySelectorAll("[tabindex='0']")]).toHaveLength(1);
  });

  it("folds the lowest-ranked tools into More when narrow, never Save or the view switch", async () => {
    // Save, History, Run | Rendered, Raw | Width: 6 × 28 + 3 gaps + 2 separators... too wide.
    rowWidth = 150;
    const history = vi.fn();
    const Harness = groups({ history });
    render(<Harness />);
    const bar = toolbar();
    await waitFor(() =>
      expect(within(bar).getByRole("button", { name: "More file actions" })).toBeTruthy(),
    );
    expect(within(bar).queryByRole("button", { name: "Width: Desktop" })).toBeNull();
    expect(within(bar).queryByRole("button", { name: "History" })).toBeNull();
    expect(within(bar).getByRole("button", { name: "Save" })).toBeTruthy();
    expect(within(bar).getByRole("button", { name: "Raw" })).toBeTruthy();
    const user = userEvent.setup();
    await user.click(within(bar).getByRole("button", { name: "More file actions" }));
    const menu = await screen.findByRole("menu");
    const items = within(menu)
      .getAllByRole("menuitem")
      .map((i) => i.textContent);
    // In the row's order: History, then Width (a submenu with its choice).
    expect(items).toEqual(["History", "WidthDesktop"]);
    await user.click(within(menu).getByRole("menuitem", { name: "History" }));
    expect(history).toHaveBeenCalledOnce();
  });

  it("a wide row folds nothing", async () => {
    rowWidth = 1000;
    const Harness = groups();
    render(<Harness />);
    await waitFor(() => expect(toolbar().getAttribute("data-kaiju-folded")).toBe("0"));
  });

  it("has no axe violations (WCAG 2.1 A and AA)", async () => {
    const Harness = groups({ dirty: true });
    const { container } = render(<Harness />);
    const found = await axe.run(container, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
      rules: { "color-contrast": { enabled: false } },
    });
    expect(found.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
  });
});

describe("a viewer's tools join the host's row (TB-3)", () => {
  function Viewer() {
    const [picking, setPicking] = useState(false);
    const hosted = useHostedTools([
      {
        id: "preview",
        tools: [
          {
            id: "pick",
            label: "Pick an element",
            pressed: picking,
            fold: FOLD.preview,
            onSelect: () => setPicking((p) => !p),
          },
        ],
      },
    ]);
    return <p>{hosted ? `hosted, picking ${picking}` : "own toolbar"}</p>;
  }
  function Host() {
    const slot = useToolbarSlot();
    return (
      <>
        <FileToolbar
          label="page.html tools"
          groups={[
            { id: "file", tools: [{ id: "save", label: "Save", onSelect: () => {} }] },
            ...slot.groups,
          ]}
        />
        <slot.Provider>
          <Viewer />
        </slot.Provider>
      </>
    );
  }

  it("publishes while mounted and always runs the viewer's latest callback", async () => {
    render(<Host />);
    const user = userEvent.setup();
    const pick = await within(toolbar()).findByRole("button", { name: "Pick an element" });
    expect(pick.getAttribute("aria-pressed")).toBe("false");
    await user.click(pick);
    expect(screen.getByText("hosted, picking true")).toBeTruthy();
    expect(
      within(toolbar())
        .getByRole("button", { name: "Pick an element" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    await user.click(within(toolbar()).getByRole("button", { name: "Pick an element" }));
    expect(screen.getByText("hosted, picking false")).toBeTruthy();
  });

  it("without a host the viewer knows to render its own", () => {
    render(<Viewer />);
    expect(screen.getByText("own toolbar")).toBeTruthy();
  });
});

describe("focus and the More menu (KOBE-970 review)", () => {
  const run = vi.fn();
  function Row({ tools }: { readonly tools: readonly ToolGroup["tools"][number][] }) {
    return <FileToolbar label="page.html tools" groups={[{ id: "file", tools }]} />;
  }
  const save = { id: "save", label: "Save", icon: SaveIcon, onSelect: () => {} };
  const history = (open: boolean) => ({
    id: "history",
    label: "History",
    icon: HistoryIcon,
    fold: FOLD.history,
    pressed: open,
    onSelect: () => {},
  });
  const runTool = {
    id: "run",
    label: "Run",
    icon: SaveIcon,
    fold: FOLD.run,
    disabled: true,
    reason: "Send a message first.",
    onSelect: run,
  };

  it("a focused tool that folds hands focus to More", async () => {
    rowWidth = 1000;
    const { rerender } = render(<Row tools={[save, history(false)]} />);
    const h = within(toolbar()).getByRole("button", { name: "History" });
    act(() => h.focus());
    rowWidth = 40;
    rerender(<Row tools={[save, history(true)]} />);
    const more = await within(toolbar()).findByRole("button", { name: "More file actions" });
    await waitFor(() => expect(document.activeElement).toBe(more));
    expect(more.getAttribute("tabindex")).toBe("0");
  });

  it("a focused tool that goes away hands focus to the first tool", async () => {
    rowWidth = 1000;
    const { rerender } = render(<Row tools={[save, history(false)]} />);
    act(() => within(toolbar()).getByRole("button", { name: "History" }).focus());
    rerender(<Row tools={[save]} />);
    await waitFor(() =>
      expect(document.activeElement).toBe(within(toolbar()).getByRole("button", { name: "Save" })),
    );
  });

  it("History keeps its name and shows open as pressed, in the row and in More", async () => {
    rowWidth = 1000;
    const { rerender } = render(<Row tools={[save, history(true)]} />);
    expect(
      within(toolbar()).getByRole("button", { name: "History" }).getAttribute("aria-pressed"),
    ).toBe("true");
    rowWidth = 40;
    rerender(<Row tools={[save, history(true), runTool]} />);
    const user = userEvent.setup();
    await user.click(await within(toolbar()).findByRole("button", { name: "More file actions" }));
    const item = await screen.findByRole("menuitemcheckbox", { name: "History" });
    expect(item.getAttribute("aria-checked")).toBe("true");
  });

  it("a disabled tool in More is focusable, says why in its text, and does nothing", async () => {
    rowWidth = 40;
    render(<Row tools={[save, runTool]} />);
    const user = userEvent.setup();
    await user.click(await within(toolbar()).findByRole("button", { name: "More file actions" }));
    const item = await screen.findByRole("menuitem", { name: /^Run/ });
    expect(item.getAttribute("aria-disabled")).toBe("true");
    expect(item.hasAttribute("data-disabled")).toBe(false);
    expect(item.textContent).toContain("Send a message first.");
    await user.keyboard("{ArrowDown}");
    await waitFor(() => expect(document.activeElement).toBe(item));
    await user.keyboard("{Enter}");
    expect(run).not.toHaveBeenCalled();
  });
});
