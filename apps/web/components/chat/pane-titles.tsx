"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { splitDocumentTitle } from "../../lib/chat/split-screen";
import { usePane, type PaneId } from "./pane-context";
import { useDocumentTitle } from "./use-document-title";

type Report = (pane: PaneId, title: string | null) => void;

const PaneTitlesContext = createContext<Report | null>(null);

/**
 * The browser tab's title with split conversations (SC-D, KOBE-919): each pane reports its
 * conversation's title and the tab names both, the first pane's first ("Report | Budget · Kaiju"),
 * rather than each pane setting it over the other.
 */
export function PaneTitlesProvider({ children }: { readonly children: ReactNode }) {
  const [titles, setTitles] = useState<Readonly<Record<PaneId, string | null>>>({
    primary: null,
    secondary: null,
  });
  const report = useCallback<Report>(
    (pane, title) =>
      setTitles((prev) => (prev[pane] === title ? prev : { ...prev, [pane]: title })),
    [],
  );
  useDocumentTitle(splitDocumentTitle(titles.primary, titles.secondary));
  const value = useMemo(() => report, [report]);
  return <PaneTitlesContext.Provider value={value}>{children}</PaneTitlesContext.Provider>;
}

/**
 * The tab's title for this pane's conversation (null: none to show): reported to the chat's
 * provider, or set directly outside it (the agent builder's test pane never sets one).
 */
export function usePaneDocumentTitle(title: string | null): void {
  const report = useContext(PaneTitlesContext);
  const pane = usePane();
  useEffect(() => {
    if (report === null) return;
    report(pane, title);
    return () => report(pane, null);
  }, [report, pane, title]);
  useDocumentTitle(report === null ? title : null);
}
