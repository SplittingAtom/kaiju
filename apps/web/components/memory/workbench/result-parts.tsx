"use client";

import { useId, useState } from "react";
import { candidateOf, type PreviewResult } from "../../../lib/memory/workbench-api";
import { visible } from "../../../lib/security/visible";
import { Button, EmptyState, Section } from "../../ui/console";
import { CandidateRow, type RowEditing } from "./candidate-row";
import { RECALL_HEADING } from "./ids";

const NOTE_SCOPE = { user: "Your notes", project: "Project notes" } as const;

/**
 * Notes (MW-D3): which `MEMORY.md` files are sent and where the 200-line cut falls; other note
 * files are listed as available to `recall`, not sent.
 */
export function NotesSection({ notes }: { readonly notes: PreviewResult["notes"] }) {
  return (
    <Section title="Notes" level={3}>
      {!notes.enabled ? (
        <p className="m-0 text-sm">The agent&apos;s Memory setting gives it no notes.</p>
      ) : notes.files.length === 0 ? (
        <EmptyState title="No notes are sent.">No MEMORY.md file applies here.</EmptyState>
      ) : (
        <ul aria-label="Notes files" className="m-0 flex list-none flex-col gap-2 p-0 text-sm">
          {notes.files.map((f) => (
            <li
              key={`${f.scope}:${f.path}`}
              className="rounded-md border border-console-border p-2"
            >
              <p className="m-0 font-medium">
                {NOTE_SCOPE[f.scope]}: {visible(f.path)}
              </p>
              <p className="m-0 text-console-muted">
                {f.sent
                  ? `Sent: ${f.lines} lines${f.cutAfterLine !== null ? `, cut after line ${f.cutAfterLine}` : ""}.`
                  : `Not sent${f.reason ? `: ${f.reason}` : "."}`}
              </p>
            </li>
          ))}
        </ul>
      )}
      {notes.topics.length > 0 && (
        <p className="m-0 mt-2 text-sm text-console-muted">
          Available to recall, not sent:{" "}
          {notes.topics.map((t) => `${visible(t.path)} (${NOTE_SCOPE[t.scope]})`).join(", ")}.
        </p>
      )}
    </Section>
  );
}

/** What `recall({ query: prompt })` would answer (MW-D1). */
export function RecallSection({
  result,
  editing,
}: {
  readonly result: PreviewResult;
  readonly editing: RowEditing;
}) {
  const recall = result.recall;
  return (
    <Section id={RECALL_HEADING} title="Recall" level={3}>
      <p className="m-0 mb-2 text-sm text-console-muted">
        What the agent would find if it called recall with this prompt (at most 8 memories).
      </p>
      {recall === null ? (
        <p className="m-0 text-sm">This agent has no recall.</p>
      ) : recall.length === 0 ? (
        <EmptyState title="Recall finds nothing.">No memory matches this prompt.</EmptyState>
      ) : (
        <ol aria-label="Recall" className="m-0 flex list-none flex-col gap-2 p-0">
          {recall.map((r) => (
            <CandidateRow
              key={r.item.id}
              item={r.item}
              layer={r.layer}
              candidate={candidateOf(result, r.item.id)}
              editing={editing}
            />
          ))}
        </ol>
      )}
    </Section>
  );
}

/** The block as the agent gets it, one click away (§5.3). */
export function RenderedBlock({ rendered }: { readonly rendered: PreviewResult["rendered"] }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  if (rendered === null)
    return <p className="m-0 mt-6 text-sm">No memory block is sent with this prompt.</p>;
  const text = [rendered.held, rendered.known, rendered.picks].filter((t) => t !== "").join("\n\n");
  return (
    <div className="mt-6">
      <Button aria-expanded={open} aria-controls={id} onClick={() => setOpen((o) => !o)}>
        {open ? "Hide the block as the agent gets it" : "Show the block as the agent gets it"}
      </Button>
      <div id={id} hidden={!open}>
        {rendered.dropped > 0 && (
          <p className="m-0 mt-2 text-sm">
            {rendered.dropped} dropped by the sandbox&apos;s own size limit.
          </p>
        )}
        <pre
          aria-label="Memory block"
          tabIndex={0}
          className="mt-2 max-h-96 overflow-auto rounded-md bg-console-panel p-2 text-xs whitespace-pre-wrap"
        >
          {visible(text)}
        </pre>
      </div>
    </div>
  );
}
