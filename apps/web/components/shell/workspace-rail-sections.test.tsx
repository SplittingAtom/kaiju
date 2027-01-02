// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { AppWindowIcon, BrainIcon, FolderIcon, FolderKanbanIcon } from "lucide-react";
import { describe, expect, it, vi } from "vitest";
import {
  FIRST_VISIT,
  withSection,
  type RailLayout,
  type SectionId,
} from "../../lib/shell/workspace-rail-sections";
import { RailAccordion, sectionHeaderId, type RailSection } from "./workspace-rail-sections";

/** KOBE-1129: the Workspace Rail's accordion (WR-1, WR-2, WR-4, WR-7, WR-9, WR-10). */
const mounts = { app: 0, appUnmounts: 0 };

function AppProbe() {
  useState(() => {
    mounts.app += 1;
    return 0;
  });
  return <p>app frame</p>;
}

const SECTIONS: readonly RailSection[] = [
  {
    id: "projects",
    title: "Projects",
    icon: FolderKanbanIcon,
    count: 3,
    keepMounted: true,
    actions: <button type="button">Manage projects</button>,
    content: <p>project rows</p>,
  },
  { id: "my-files", title: "My Files", icon: FolderIcon, keepMounted: true, content: <p>files</p> },
  { id: "app:lake", title: "Lake picker", icon: AppWindowIcon, content: <AppProbe /> },
  { id: "memory", title: "Agent Notes", icon: BrainIcon, keepMounted: true, content: <p>notes</p> },
];

function Harness({
  single = false,
  initial = FIRST_VISIT,
  onResize = () => undefined,
  sections = SECTIONS,
}: {
  readonly single?: boolean;
  readonly initial?: RailLayout;
  readonly onResize?: (next: RailLayout) => void;
  readonly sections?: readonly RailSection[];
}) {
  const [layout, setLayout] = useState(initial);
  return (
    <RailAccordion
      sections={sections}
      layout={layout}
      single={single}
      onToggle={(id: SectionId, open: boolean) =>
        setLayout((l) => withSection(l, id, open, { single }))
      }
      onResize={(next) => {
        onResize(next);
        setLayout(next);
      }}
    />
  );
}

const header = (name: string) => screen.getByRole("button", { name: new RegExp(`^${name}`) });

describe("RailAccordion", () => {
  it("is a WAI-ARIA accordion: headers in order, aria-expanded and aria-controls (WR-1, WR-7)", () => {
    render(<Harness />);
    const buttons = screen
      .getAllByRole("button")
      .filter((b) => b.hasAttribute("aria-expanded"))
      .map((b) => b.textContent);
    expect(buttons).toEqual(["Projects3", "My Files", "Lake picker", "Agent Notes"]);
    const projects = header("Projects");
    expect(projects.getAttribute("aria-expanded")).toBe("true");
    const panel = document.getElementById(projects.getAttribute("aria-controls") ?? "");
    expect(panel?.getAttribute("role")).toBe("region");
    expect(panel?.getAttribute("aria-labelledby")).toBe(sectionHeaderId("projects"));
    expect(header("Agent Notes").getAttribute("aria-expanded")).toBe("false");
    // WR-9: the header's actions sit beside the toggle, not inside it.
    expect(screen.getByRole("button", { name: "Manage projects" }).closest("h3")).toBeNull();
  });

  it("moves between headers with Up, Down, Home and End; Enter and Space toggle (WR-7)", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    header("Projects").focus();
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(header("My Files"));
    await user.keyboard("{End}");
    expect(document.activeElement).toBe(header("Agent Notes"));
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(header("Projects"));
    await user.keyboard("{ArrowUp}{Home}");
    expect(document.activeElement).toBe(header("Projects"));
    await user.keyboard("{Enter}");
    expect(header("Projects").getAttribute("aria-expanded")).toBe("false");
    await user.keyboard(" ");
    expect(header("Projects").getAttribute("aria-expanded")).toBe("true");
  });

  it("keeps several open with a divider between them, and keeps files mounted when closed (WR-2)", async () => {
    const user = userEvent.setup();
    const onResize = vi.fn();
    render(<Harness onResize={onResize} />);
    const divider = screen.getByRole("separator", { name: "Resize Projects and My Files" });
    fireEvent.keyDown(divider, { key: "ArrowDown" });
    expect(onResize).toHaveBeenCalledTimes(1);
    await user.click(header("Projects"));
    // Closed but kept: hidden, not unmounted.
    const rows = screen.getByText("project rows", { selector: "p" });
    expect(rows.closest("[role='region']")?.hasAttribute("hidden")).toBe(true);
    expect(screen.queryByRole("separator")).toBeNull();
  });

  it("double-clicking the divider gives both sections an equal share (WR-2)", () => {
    const onResize = vi.fn();
    render(
      <Harness
        onResize={onResize}
        initial={{ ...FIRST_VISIT, sizes: { projects: 2, "my-files": 0.5, memory: 3 } }}
      />,
    );
    fireEvent.doubleClick(screen.getByRole("separator", { name: "Resize Projects and My Files" }));
    expect(onResize).toHaveBeenLastCalledWith(
      expect.objectContaining({ sizes: { projects: 1.25, "my-files": 1.25, memory: 3 } }),
    );
  });

  it("a drag counts from where it began, however often the pointer reports (KOBE-1222)", () => {
    const onResize = vi.fn();
    render(<Harness onResize={onResize} />);
    // The layout on screen stays a step behind, as it does between two pointer events.
    for (const id of ["projects", "my-files"]) {
      const el = document.querySelector(`[data-kaiju-section="${id}"]`) as HTMLElement;
      el.getBoundingClientRect = () => ({ height: 400 }) as DOMRect;
    }
    const divider = screen.getByRole("separator", { name: "Resize Projects and My Files" });
    fireEvent.pointerDown(divider, { button: 0, clientY: 400 });
    for (let y = 399; y >= 340; y--) fireEvent.pointerMove(divider, { clientY: y });
    fireEvent.pointerUp(divider);
    expect(onResize).toHaveBeenLastCalledWith(
      expect.objectContaining({ sizes: { projects: 0.85, "my-files": 1.15 } }),
    );
  });

  it("draws the divider over the next section, so the mouse reaches all of it (KOBE-1151)", () => {
    // The divider overlaps the section below by half its height (negative margin); without its
    // own stacking that section, later in the page, covered it and took the pointer.
    const css = readFileSync("components/shell/workspace-rail.module.css", "utf8");
    const at = css.indexOf(".accDivider {");
    const rule = css.slice(at, css.indexOf("}", at));
    expect(rule).toMatch(/position:\s*relative;/);
    expect(rule).toMatch(/z-index:\s*[1-9]/);
  });

  it("loads an app only while its section is open (WR-4)", async () => {
    const user = userEvent.setup();
    mounts.app = 0;
    render(<Harness />);
    expect(screen.queryByText("app frame")).toBeNull();
    await user.click(header("Lake picker"));
    expect(screen.getByText("app frame")).toBeTruthy();
    expect(mounts.app).toBe(1);
    await user.click(header("Lake picker"));
    expect(screen.queryByText("app frame")).toBeNull();
    await user.click(header("Lake picker"));
    expect(mounts.app).toBe(2);
  });

  it("opens one section at a time on a phone (WR-10)", async () => {
    const user = userEvent.setup();
    render(<Harness single />);
    // The stored layout has two open: the phone shows the first only.
    expect(header("Projects").getAttribute("aria-expanded")).toBe("true");
    expect(header("My Files").getAttribute("aria-expanded")).toBe("false");
    await user.click(header("Agent Notes"));
    expect(header("Agent Notes").getAttribute("aria-expanded")).toBe("true");
    expect(header("Projects").getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("separator")).toBeNull();
  });

  it("leaves out a hidden section's header (Memory switched off)", () => {
    render(
      <Harness
        sections={SECTIONS.map((s) =>
          s.id === "memory" ? { ...s, hidden: true, eager: true } : s,
        )}
      />,
    );
    expect(screen.queryByRole("button", { name: /^Memory/ })).toBeNull();
    // Its eager content is still mounted (it reports whether memory is on).
    expect(screen.getByText("notes", { selector: "p" })).toBeTruthy();
  });
});
