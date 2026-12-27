// @vitest-environment happy-dom
import { cleanup, render, renderHook, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { NodeList, type NodeListProps } from "./thread-node-list";
import { ThreadRowsSkeleton, useListedOnce } from "./thread-list-loading";

afterEach(cleanup);

describe("useListedOnce (KOBE-1137)", () => {
  it("is false while the first list loads, then true for good", () => {
    const { result, rerender } = renderHook(({ loading }) => useListedOnce(loading), {
      initialProps: { loading: true },
    });
    expect(result.current).toBe(false);
    rerender({ loading: false });
    expect(result.current).toBe(true);
    // A later read (another folder, a reload) does not hide the rail again.
    rerender({ loading: true });
    expect(result.current).toBe(true);
  });

  it("is true at once when the list is already in", () => {
    const { result } = renderHook(() => useListedOnce(false));
    expect(result.current).toBe(true);
  });
});

describe("ThreadRowsSkeleton", () => {
  it("reserves rows of the real rows' height, hidden from assistive technology", () => {
    const { container } = render(<ThreadRowsSkeleton />);
    const rows = container.querySelectorAll("li");
    expect(rows).toHaveLength(6);
    for (const row of rows) expect(row.className).toContain("h-8");
    expect(container.querySelector("ul")?.getAttribute("aria-hidden")).toBe("true");
    expect(screen.getByRole("status").textContent).toBe("Loading threads");
  });
});

const props = (over: Partial<NodeListProps>): NodeListProps => ({
  node: { kind: "current" },
  groups: [],
  archived: [],
  archivedNotes: new Map(),
  trash: [],
  loading: false,
  hasMore: false,
  hasSubfolders: false,
  isOpen: () => true,
  onToggle: () => {},
  onMove: () => {},
  ...over,
});

describe("NodeList while the list loads", () => {
  it("shows skeleton rows, not the empty message", () => {
    const { container } = render(<NodeList {...props({ loading: true })} />);
    expect(container.querySelector("[data-kaiju-thread-skeleton]")).not.toBeNull();
    expect(screen.queryByText("No threads yet.")).toBeNull();
  });

  it("shows the empty message once loaded with nothing", () => {
    const { container } = render(<NodeList {...props({ loading: false })} />);
    expect(container.querySelector("[data-kaiju-thread-skeleton]")).toBeNull();
    expect(screen.getByText("No threads yet.")).toBeTruthy();
  });
});
