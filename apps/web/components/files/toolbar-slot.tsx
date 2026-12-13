"use client";

/**
 * Tools a viewer hands to the file toolbar it sits under (KOBE-970, TB-3): the rendered HTML
 * preview's width, zoom, Reload, Pick and errors join the editor's one row instead of making a
 * second. The editor provides a slot; the viewer publishes its groups into it while mounted (and
 * renders its own toolbar when no slot is there). The row always calls the viewer's latest
 * callbacks, and re-renders only when what the tools show changes.
 */
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { toolsShape, type Tool, type ToolGroup } from "../../lib/files/toolbar";

interface SlotStore {
  get(): readonly ToolGroup[];
  set(groups: readonly ToolGroup[] | null): void;
  subscribe(listener: () => void): () => void;
}

const EMPTY: readonly ToolGroup[] = [];

function slotStore(): SlotStore {
  let groups = EMPTY;
  let shape = toolsShape(EMPTY);
  const listeners = new Set<() => void>();
  return {
    get: () => groups,
    set(next) {
      const nextShape = toolsShape(next ?? EMPTY);
      if (nextShape === shape) return;
      groups = next ?? EMPTY;
      shape = nextShape;
      for (const l of listeners) l();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

const SlotContext = createContext<SlotStore | null>(null);

/** The host side: the provider to wrap the viewer in, and the groups it has published. */
export function useToolbarSlot(): {
  readonly groups: readonly ToolGroup[];
  readonly Provider: (p: { readonly children: ReactNode }) => ReactNode;
} {
  const [store] = useState(slotStore);
  const groups = useSyncExternalStore(store.subscribe, store.get, () => EMPTY);
  const [Provider] = useState(
    () =>
      function ToolbarSlot({ children }: { readonly children: ReactNode }) {
        return <SlotContext.Provider value={store}>{children}</SlotContext.Provider>;
      },
  );
  return { groups, Provider };
}

const findTool = (groups: readonly ToolGroup[], id: string): Tool | undefined =>
  groups.flatMap((g) => g.tools).find((t) => t.id === id);

/** Each callback goes through `latest`, so a published tool never runs a stale closure. */
function proxied(
  groups: readonly ToolGroup[],
  latest: { current: readonly ToolGroup[] },
): readonly ToolGroup[] {
  const call = (id: string) => findTool(latest.current, id) as Record<string, unknown> | undefined;
  return groups.map((g) => ({
    ...g,
    tools: g.tools.map((t) => {
      const copy: Record<string, unknown> = { ...t };
      for (const [key, value] of Object.entries(t)) {
        if (typeof value !== "function" || key === "icon") continue;
        copy[key] = (...args: unknown[]) =>
          (call(t.id)?.[key] as ((...a: unknown[]) => unknown) | undefined)?.(...args);
      }
      return copy as unknown as Tool;
    }),
  }));
}

/**
 * The viewer side: publishes `groups` to the enclosing slot while mounted. True when a slot took
 * them (the viewer then renders no toolbar of its own).
 */
export function useHostedTools(groups: readonly ToolGroup[]): boolean {
  const store = useContext(SlotContext);
  const latest = useRef(groups);
  useLayoutEffect(() => {
    latest.current = groups;
    store?.set(proxied(groups, latest));
  });
  useEffect(() => () => store?.set(null), [store]);
  return store !== null;
}
