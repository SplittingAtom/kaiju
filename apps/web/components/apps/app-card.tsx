"use client";

import { AppWindowIcon } from "lucide-react";
import { useState } from "react";
import { textReason } from "../../lib/apps/app-results";
import { useKaijuExtras } from "../chat/kaiju-runtime";
import { isReadOnlyThread } from "../chat/project-bar";
import { INLINE_HEIGHT } from "./app-frame";
import { SideLine, type SideOpen } from "./app-side-line";
import { useThreadApps } from "./thread-apps";
import { AppPlaceholder, LiveApp } from "./tool-card-app";

/**
 * A rail-launched app card in the conversation (KOBE-440, spec MA3, MA11): a header Kaiju draws
 * ("You opened _app_ from _connector_"), then the app rendered from the stored result of its
 * opening tool, acting as the viewer (T12), with Expand, lazy loading and the thread's 3 live
 * frames like a tool card's app; or the text card's one-line reason. The model sees only the
 * card's text result, fenced as untrusted data, in its next run.
 */
export function AppCardPart({ data }: { readonly data: { entryId: string; tool: string } }) {
  const apps = useThreadApps();
  const readOnly = isReadOnlyThread(useKaijuExtras());
  const view = apps?.byEntry.get(data.entryId);
  const title = view?.app?.title ?? view?.tool ?? data.tool;
  const who = readOnly ? "The owner opened" : "You opened";
  // Open in the side column: the header is the card's one line, bringing it forward (KOBE-976).
  const [side, setSide] = useState<SideOpen | null>(null);
  const said = (
    <>
      <AppWindowIcon aria-hidden className="size-3.5" />
      <span className="min-w-0 flex-1">
        {who} {title}
        {view ? ` from ${view.connectorName}` : ""}
      </span>
    </>
  );
  return (
    <section
      className="border-border overflow-hidden rounded-lg border"
      data-kaiju-app-card-entry={data.entryId}
      aria-label={`${title} app`}
    >
      <header className="text-muted-foreground flex items-center gap-2 px-3 py-2 text-xs">
        {side === null ? (
          said
        ) : (
          <SideLine side={side} className="gap-2">
            {said}
          </SideLine>
        )}
      </header>
      {!apps || !view ? (
        <AppPlaceholder height={INLINE_HEIGHT} label="Loading app" />
      ) : view.view !== "app" ? (
        <p
          className="text-muted-foreground border-t px-3 py-2 text-xs"
          data-kaiju-app-text={view.reason}
        >
          {textReason(view)}
        </p>
      ) : (
        <LiveApp apps={apps} view={view} onSide={setSide} />
      )}
    </section>
  );
}
