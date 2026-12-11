"use client";

import { useEffect, useId, useRef, useState } from "react";
import type { ApiError } from "../../../lib/api/client";
import {
  ASK_INSTRUCTION_MAX_CHARS,
  failingCasesOf,
  improveRequest,
  selectionRequest,
  type DraftRef,
  type ScorecardDetails,
} from "../../../lib/skills/ask-kaiju";
import { Button, Field, Textarea } from "../../ui/console";
import { ActionError } from "./action-error";

/**
 * The builder's way to the conversation's agent (KOBE-964, spec skill-builder SB-13): a request
 * goes into the conversation's composer, marked as from the skill builder, for the member to
 * check and send (never sent by itself, as an app's message). False when no composer took it.
 */
export type Ask = (text: string) => boolean;

export const ASK_SENT =
  "The request is in the chat box: check it, then send it. Kaiju's changes show here as a revision with a diff and Undo.";
const NO_COMPOSER: ApiError = {
  status: 0,
  code: "no_composer",
  message:
    "The chat box of this conversation isn't available (open the conversation, or you can only read it), or the request is too long.",
};

/** The text selected in a file's editor (a textarea or input inside the Files pane). */
export interface FileSelection {
  readonly path: string;
  readonly text: string;
}

/** Reads the selection of the field an `onSelect` came from. */
export function selectionIn(target: EventTarget | null): string {
  if (!(target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement)) return "";
  const { selectionStart: start, selectionEnd: end, value } = target;
  return start === null || end === null || end <= start ? "" : value.slice(start, end);
}

/**
 * "Ask Kaiju to change this" (select and ask): select text in the file, say what should change,
 * and the scoped request (draft, file, the selected text, the instruction) goes to the chat box.
 */
export function SelectAndAsk({
  draft,
  selection,
  ask,
}: {
  readonly draft: DraftRef;
  readonly selection: FileSelection | null;
  readonly ask: Ask;
}) {
  const hintId = useId();
  const [open, setOpen] = useState(false);
  const [instruction, setInstruction] = useState("");
  const [error, setError] = useState<ApiError | null>(null);
  const [status, setStatus] = useState("");
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (open) field.current?.focus();
  }, [open]);
  const has = selection !== null && selection.text.trim() !== "";

  const send = () => {
    if (!selection || instruction.trim() === "") return;
    const ok = ask(
      selectionRequest({ draft, path: selection.path, selection: selection.text, instruction }),
    );
    if (!ok) {
      setError(NO_COMPOSER);
      return;
    }
    setError(null);
    setOpen(false);
    setInstruction("");
    setStatus(ASK_SENT);
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          disabled={!has}
          aria-describedby={hintId}
          aria-expanded={open}
          onClick={() => {
            setStatus("");
            setOpen(true);
          }}
        >
          Ask Kaiju to change this
        </Button>
        <span id={hintId} className="text-sm text-console-muted">
          {has
            ? `${selection.text.length.toLocaleString()} characters of ${selection.path} selected.`
            : "Select text in the file first."}
        </span>
      </div>
      {open && has && (
        <form
          className="flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            send();
          }}
        >
          <Field label="What should change?">
            <Textarea
              ref={field}
              rows={3}
              maxLength={ASK_INSTRUCTION_MAX_CHARS}
              value={instruction}
              onChange={(e) => setInstruction(e.target.value)}
            />
          </Field>
          <div className="flex gap-2">
            <Button
              type="submit"
              size="sm"
              variant="primary"
              disabled={instruction.trim() === ""}
            >
              Put the request in the chat
            </Button>
            <Button type="button" size="sm" onClick={() => setOpen(false)}>
              Cancel
            </Button>
          </div>
        </form>
      )}
      {error && <ActionError error={error} />}
      <p role="status" className="m-0 text-sm">
        {status}
      </p>
    </div>
  );
}

/**
 * "Improve from failures" under an eval's scorecard: the failing cases and why, as a request for
 * the agent to propose edits (each lands as a revision with a diff and Undo).
 */
export function ImproveFromFailures({
  draft,
  card,
  ask,
}: {
  readonly draft: DraftRef;
  readonly card: ScorecardDetails;
  readonly ask: Ask;
}) {
  const [error, setError] = useState<ApiError | null>(null);
  const [status, setStatus] = useState("");
  const failing = failingCasesOf(card);
  return (
    <div className="mt-2 flex flex-col gap-1">
      {failing.length > 0 && (
        <div>
          <Button
            size="sm"
            onClick={() => {
              if (!ask(improveRequest({ draft, failing }))) {
                setError(NO_COMPOSER);
                return;
              }
              setError(null);
              setStatus(ASK_SENT);
            }}
          >
            Improve from failures
          </Button>{" "}
          <span className="text-sm text-console-muted">
            {failing.length} {failing.length === 1 ? "case" : "cases"} failed.
          </span>
        </div>
      )}
      {error && <ActionError error={error} />}
      <p role="status" className="m-0 text-sm">
        {status}
      </p>
    </div>
  );
}
