"use client";

/**
 * The composer's list of shared folders (KOBE-1209, AT2): a checkbox each, ticked = attached. A
 * folder of the conversation's project stays ticked: it comes off on the project's page. Loaded
 * when it is opened.
 */
import { useEffect, useId, useRef, useState } from "react";
import {
  isProjectOnly,
  ownCount,
  sourceText,
  unavailableText,
} from "../../lib/folders/conversation-folders";
import { visible } from "../../lib/security/visible";
import { useWorkspaceProjects } from "../projects/workspace-projects";
import type { ConversationFolders } from "./use-conversation-folders";

/** More folders than this and the list gets a filter field. */
export const FILTER_AFTER = 8;

const NOTE = "text-muted-foreground m-0 px-2 text-xs";

export default function ConversationFoldersPanel({
  conversation,
}: {
  readonly conversation: ConversationFolders;
}) {
  const ctx = useWorkspaceProjects();
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [saving, setSaving] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const id = useId();
  const { ready, folders, limit, canChange, sending } = conversation;
  const status = ctx?.foldersStatus ?? "idle";
  const loaded = ready && status === "ready";

  // The list comes after the popover took the focus: it goes to the first control then.
  useEffect(() => {
    if (!loaded || box.current?.contains(document.activeElement)) return;
    box.current?.querySelector<HTMLElement>("input, a")?.focus();
  }, [loaded]);

  const attached = new Map(folders.map((f) => [f.id, f]));
  // An archived folder is attached nowhere new; where it is attached it can be taken off.
  const live = [...(ctx?.folders.values() ?? [])].filter(
    (f) => f.archivedAt === null && !attached.has(f.id),
  );
  const all = [...folders, ...live].sort((a, b) => a.name.localeCompare(b.name));
  const needle = query.trim().toLowerCase();
  const shown = all.filter((f) => f.name.toLowerCase().includes(needle));
  const full = ownCount(folders) >= limit;

  const toggle = async (folder: { id: string; name: string }, attach: boolean) => {
    if (saving !== null) return;
    setSaving(folder.id);
    setError(null);
    setNotice("");
    const refused = await conversation.set(folder.id, attach);
    setSaving(null);
    if (refused === undefined)
      setNotice(`${attach ? "Attached" : "Took off"} ${visible(folder.name)}.`);
    else setError(refused);
  };

  return (
    <div ref={box} className="flex flex-col gap-1">
      <p className={NOTE}>The agent can read the folders you attach to this conversation.</p>
      {!loaded && status !== "error" && (
        <p role="status" className={NOTE}>
          Loading…
        </p>
      )}
      {status === "error" && (
        <p role="alert" className="m-0 px-2 text-xs">
          The shared folders could not be read.{" "}
          <button type="button" className="underline" onClick={() => ctx?.reload()}>
            Try again
          </button>
        </p>
      )}
      {all.length > FILTER_AFTER && (
        <input
          type="search"
          aria-label="Filter shared folders"
          placeholder="Filter shared folders"
          className="bg-background rounded-md border px-2 py-1 text-sm"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      )}
      {loaded && (
        <div
          role="group"
          aria-label="Shared folders for this conversation"
          className="flex max-h-56 flex-col overflow-y-auto"
        >
          {shown.length === 0 && (
            <p className={NOTE}>
              {needle === "" ? "No shared folders yet." : "No shared folder matches."}
            </p>
          )}
          {shown.map((f, i) => {
            const here = attached.get(f.id);
            const locked = here !== undefined && isProjectOnly(here);
            const why = here && unavailableText(here);
            const words = [
              f.archivedAt === null ? undefined : "Archived",
              here && sourceText(here),
              why,
            ].filter(Boolean);
            const wordsId = `${id}-${i}`;
            return (
              <div key={f.id} className="flex flex-col">
                <label className="hover:bg-muted has-[:focus-visible]:ring-ring flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm has-[:disabled]:cursor-not-allowed has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-inset">
                  <input
                    type="checkbox"
                    className="accent-foreground"
                    checked={here !== undefined}
                    disabled={!canChange || sending || locked || (here === undefined && full)}
                    aria-busy={saving === f.id || undefined}
                    aria-describedby={words.length > 0 ? wordsId : undefined}
                    onChange={(e) => void toggle(f, e.target.checked)}
                  />
                  <span className="min-w-0 truncate" title={visible(f.name)}>
                    {visible(f.name)}
                  </span>
                </label>
                {words.length > 0 && (
                  <span id={wordsId} className="text-muted-foreground ps-8 pe-2 pb-1 text-xs">
                    {words.join(" · ")}
                  </span>
                )}
              </div>
            );
          })}
        </div>
      )}
      {full && (
        <p className={NOTE}>
          A conversation can have {limit} shared folders of its own. Take one off to attach another.
        </p>
      )}
      {error !== null && (
        <p role="alert" className="text-destructive m-0 px-2 text-xs">
          {error}
        </p>
      )}
      <p role="status" className="sr-only">
        {notice}
      </p>
    </div>
  );
}
