"use client";

import { useAuiState } from "@assistant-ui/react";
import { createContext, useContext, type ReactNode } from "react";
import { messageMeta } from "../../lib/chat/projection/types";
import { useKaijuExtras } from "../chat/kaiju-runtime";
import { useUsedSkills } from "../chat/skill-badge";

/**
 * A test-chat exchange saved as an eval case (KOBE-964, spec skill-builder SB-13): each answer of
 * a skill test chat gets "Save as eval case"; the form above the chat starts from the prompt,
 * whether the draft was used and the reply (`save-test-case.tsx`). This file is the chat's part:
 * only a skill test pane provides the context, so other conversations show nothing.
 */

export interface TestExchange {
  readonly prompt: string;
  readonly answer: string;
  /** The answer's steps read the draft's SKILL.md (the Used-skill badge). */
  readonly triggered: boolean;
}

const SaveCaseContext = createContext<((exchange: TestExchange) => void) | null>(null);

export function SaveCaseProvider({
  onSave,
  children,
}: {
  readonly onSave: ((exchange: TestExchange) => void) | null;
  readonly children: ReactNode;
}) {
  return <SaveCaseContext.Provider value={onSave}>{children}</SaveCaseContext.Provider>;
}

/** On an answer of a skill test chat: "Save as eval case". Nothing elsewhere. */
export function SaveAsCaseAction() {
  const save = useContext(SaveCaseContext);
  const extras = useKaijuExtras();
  const parentId = useAuiState((s) => s.message.parentId);
  const answer = useAuiState((s) =>
    s.message.content.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("\n"),
  );
  const used = useUsedSkills();
  if (save === null) return null;
  const item = extras?.projection.items.find((i) => i.message.id === parentId);
  const meta = item ? messageMeta(item.message) : undefined;
  const prompt = meta?.kind === "user" ? meta.text : "";
  if (prompt.trim() === "") return null;
  return (
    <button
      type="button"
      className="rounded-md px-1.5 text-xs hover:bg-muted focus-visible:outline-2"
      onClick={() => save({ prompt, answer, triggered: used.length > 0 })}
    >
      Save as eval case
    </button>
  );
}

