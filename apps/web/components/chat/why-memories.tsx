"use client";

import { useAuiState } from "@assistant-ui/react";
import { messageMeta } from "../../lib/chat/projection/types";
import { stashPrompt, workbenchHref } from "../../lib/memory/workbench-api";
import { IconAction } from "../shell/icon-action";
import { useAnswerRunId } from "./answer-feedback";
import { useKaijuExtras } from "./kaiju-runtime";
import { isReadOnlyThread } from "./project-bar";

/**
 * "Why these memories?" on an answer (KOBE-958, spec MW-9 and §5.2): opens My memory › Workbench
 * started from the message this answer replied to, with its text as the prompt. Only on your own
 * conversation (only your own messages can be a starting point) and on an answer with a run.
 */
export function WhyMemoriesAction() {
  const extras = useKaijuExtras();
  const runId = useAnswerRunId();
  const parentId = useAuiState((s) => s.message.parentId);
  if (runId === undefined || isReadOnlyThread(extras)) return null;
  const item = extras?.projection.items.find((i) => i.message.id === parentId);
  const meta = item ? messageMeta(item.message) : undefined;
  const prompt = meta?.kind === "user" ? meta.text : "";
  return (
    <IconAction
      command="why-memories"
      size="sm"
      href={workbenchHref(runId)}
      onClick={() => stashPrompt(runId, prompt)}
    />
  );
}
