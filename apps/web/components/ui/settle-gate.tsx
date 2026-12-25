"use client";

import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

/**
 * Pages whose parts load on their own (KOBE-1081, perf P2): without a gate each part grows when
 * its answer arrives and pushes the parts below it down (CLS 0.3–0.7 on the Site home, Skill tags
 * and the memory pages). The gate keeps the page laid out but hidden, with a placeholder in its
 * place, until every part that reported a first load (`useSettleReport`) has its answer, then
 * shows it whole: content that appears is not a layout shift, content that moves is. A slow part
 * does not hold the page longer than `maxWaitMs`; after that it grows in place as before.
 */
interface Gate {
  readonly open: () => void;
  readonly close: () => void;
  /** Shows the page if nothing is open (looked at again a frame later). */
  readonly check: () => void;
  readonly reveal: () => void;
}

const GateContext = createContext<Gate | null>(null);

const nextFrame = (fn: () => void) => {
  if (typeof requestAnimationFrame === "function") requestAnimationFrame(fn);
  else setTimeout(fn, 16);
};

/** How long a page waits for its slowest first load before showing what it has. */
export const SETTLE_MAX_WAIT_MS = 1_500;

/**
 * Reports a part's first load to the enclosing gate (none: nothing happens): the page stays
 * hidden while `ready` is false. Call it unconditionally in any component that renders late.
 */
export function useSettleReport(ready: boolean): void {
  const gate = useContext(GateContext);
  useEffect(() => {
    if (gate === null || ready) return;
    gate.open();
    return () => gate.close();
  }, [gate, ready]);
}

/**
 * A page opened with a query or a fragment points at something in it (a proposal, a review, a
 * row): it shows at once, so focus and scrolling can reach that (a hidden page can't take them).
 */
export function opensAtTarget(location: Pick<Location, "search" | "hash">): boolean {
  return location.search.length > 1 || location.hash.length > 1;
}

/** Only ever rendered in the browser (after the console's access check), so `window` is there. */
export function SettleGate({
  children,
  skip = false,
  maxWaitMs = SETTLE_MAX_WAIT_MS,
  placeholder,
}: {
  readonly children: ReactNode;
  /** Show at once; also when the address points into the page (`opensAtTarget`). */
  readonly skip?: boolean;
  readonly maxWaitMs?: number;
  /** What stands in while the page loads; a quiet status line by default. */
  readonly placeholder?: ReactNode;
}) {
  const [settled, setSettled] = useState(
    () => skip || (typeof window !== "undefined" && opensAtTarget(window.location)),
  );
  const pending = useRef(0);
  const settledRef = useRef(settled);
  const gate = useMemo<Gate>(() => {
    const reveal = () => {
      if (settledRef.current) return;
      settledRef.current = true;
      setSettled(true);
    };
    // A part that finishes can mount the next one (a list whose rows load their own detail),
    // which registers in the same commit's effects: look again a frame later.
    const check = () => {
      if (settledRef.current || pending.current > 0) return;
      nextFrame(() => {
        if (pending.current === 0) reveal();
      });
    };
    return {
      open: () => {
        pending.current += 1;
      },
      close: () => {
        pending.current = Math.max(0, pending.current - 1);
        check();
      },
      check,
      reveal,
    };
  }, []);

  useEffect(() => {
    // The parts' own effects ran first (children before parents): nothing open means nothing late.
    gate.check();
    const timer = setTimeout(gate.reveal, maxWaitMs);
    return () => clearTimeout(timer);
  }, [gate, maxWaitMs]);

  return (
    <GateContext.Provider value={settled ? null : gate}>
      {!settled &&
        (placeholder ?? (
          <p role="status" className="m-0 min-h-24 text-console-muted">
            Loading…
          </p>
        ))}
      {/* `contents` only once shown: its display would override `hidden`. */}
      <div hidden={!settled} className={settled ? "contents" : undefined}>
        {children}
      </div>
    </GateContext.Provider>
  );
}
