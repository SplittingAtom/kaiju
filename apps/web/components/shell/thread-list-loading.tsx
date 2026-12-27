"use client";

import { useState } from "react";
import { Skeleton } from "../ui/skeleton";
import chat from "../chat/chat.module.css";

/**
 * The Threads panel's first list read (KOBE-1137, perf P2): true once the list has answered once,
 * and stays true (a folder change or a reload that reads again does not take it back). Until then
 * the panel shows skeleton rows and keeps its workspace rail hidden: the thread column is as wide
 * as its titles, so the rail beside it would move sideways when they arrive (the panel's layout
 * shift, CLS 0.14 on the test install). Content that appears is not a shift; content that moves is.
 */
export function useListedOnce(loading: boolean): boolean {
  const [listed, setListed] = useState(!loading);
  // Derived during render (not an effect), so the rows and the rail appear in the same paint.
  if (!loading && !listed) setListed(true);
  return listed;
}

/** Widths in rem, so the column is laid out as for real titles (none of them a percentage). */
const ROW_WIDTHS = ["w-56", "w-44", "w-64", "w-48", "w-52", "w-40"] as const;

/**
 * Rows of the real rows' height (2 rem, the list's 0.125 rem gap) while the first list loads: a
 * quiet hint of what is coming, without a "Loading…" line that would make the panel feel slow.
 * Hidden from assistive technology; the polite "Loading threads" status says it once.
 */
export function ThreadRowsSkeleton() {
  return (
    <div data-kaiju-thread-skeleton="">
      <p role="status" className="sr-only">
        Loading threads
      </p>
      <ul aria-hidden className={chat.threadList}>
        {ROW_WIDTHS.map((width) => (
          <li key={width} className="flex h-8 items-center px-2">
            <Skeleton className={`h-4 max-w-full ${width} motion-reduce:animate-none`} />
          </li>
        ))}
      </ul>
    </div>
  );
}
