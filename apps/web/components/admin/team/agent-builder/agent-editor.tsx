"use client";

import type { AgentMemorySetting } from "@kaiju/protocol";
import { useState, type ReactNode } from "react";
import {
  EDITOR_SECTIONS,
  type EditorSection,
  type FieldErrors,
  type FormState,
} from "../../../../lib/admin/agent-builder/form-model";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../../../ui/console";
import { CapabilitiesFields } from "./capabilities-section";
import { DraftMemoryField } from "./draft-memory-field";
import { EditorWidthContext, type EditorWidth } from "./editor-layout";
import { InstructionsFields, PromptSelectAndAsk, type PromptAsk } from "./instructions-section";
import { OverviewFields, type AgentStanding } from "./overview-section";

export const SECTION_LABELS: Readonly<Record<EditorSection, string>> = {
  overview: "Overview",
  instructions: "Instructions",
  capabilities: "Capabilities",
  test: "Test",
  history: "History",
};

/** What the page puts in each section beside the draft's own fields. */
export interface EditorSlots {
  /** A new agent's slug field (Overview). */
  readonly slugField?: ReactNode;
  /** Owner and status (Overview); absent before the agent exists. */
  readonly standing?: AgentStanding | undefined;
  /** Beside the status (Overview): Schedule this agent (KOBE-1035). */
  readonly standingActions?: ReactNode;
  /** Above the Instructions fields: the helpers beside a chat (KOBE-1035). */
  readonly instructionsTop?: ReactNode;
  /** Above the Capabilities fields: the pending changes to confirm (spec 5.5). */
  readonly capabilitiesTop?: ReactNode;
  /** Below the Capabilities fields: memory, skill versions and the like. */
  readonly capabilities?: ReactNode;
  /** The draft's memory field (an existing agent's draft, KOBE-1030). */
  readonly draftMemory?:
    | {
        readonly value: AgentMemorySetting | null;
        readonly onChange: (memory: AgentMemorySetting | null) => void;
      }
    | undefined;
  /** Beside a chat: Ask Kaiju to change the text selected in the prompt (KOBE-1039). */
  readonly promptAsk?: PromptAsk | undefined;
  readonly test: ReactNode;
  readonly history: ReactNode;
}

/**
 * The shared agent editor (KOBE-1031, spec AB-11, AB-12): one component set for the Agents page,
 * the team console and the site console's gallery editor, at full width there and at column width
 * beside a chat. Five sections in a keyboard tablist (arrows, Home, End): Overview, Instructions,
 * Capabilities, Test and History. Every panel stays mounted, so edits, errors, a running test chat
 * and loaded history survive a switch; the inactive ones are hidden. The draft's fields sit in a
 * form per section (Enter saves from any of them); the Save / Publish row given by the page shows
 * above the sections, and `announce` is read out politely (agent and co-editor changes).
 */
export function AgentEditor({
  width = "full",
  section,
  onSectionChange,
  form,
  prompt,
  errors,
  readOnly,
  actions,
  announce,
  slots,
  onFormChange,
  onPromptChange,
  onSubmit,
}: {
  readonly width?: EditorWidth;
  readonly section: EditorSection;
  readonly onSectionChange: (section: EditorSection) => void;
  readonly form: FormState;
  readonly prompt: string;
  readonly errors: FieldErrors;
  readonly readOnly: boolean;
  /** The Save / Publish row; absent when the agent can't be changed. */
  readonly actions?: ReactNode;
  /** The latest change to announce in the polite live region, or null. */
  readonly announce?: string | null;
  readonly slots: EditorSlots;
  readonly onFormChange: (form: FormState) => void;
  readonly onPromptChange: (prompt: string) => void;
  readonly onSubmit: () => void;
}) {
  const [promptSelected, setPromptSelected] = useState("");
  const fields = (content: ReactNode) => (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (!readOnly) onSubmit();
      }}
      noValidate
    >
      {content}
    </form>
  );
  const body: Readonly<Record<EditorSection, ReactNode>> = {
    overview: fields(
      <OverviewFields
        form={form}
        errors={errors}
        readOnly={readOnly}
        slugField={slots.slugField}
        standing={slots.standing}
        standingActions={slots.standingActions}
        onChange={onFormChange}
      />,
    ),
    instructions: (
      <>
        {slots.instructionsTop}
        {fields(
          <InstructionsFields
            form={form}
            prompt={prompt}
            errors={errors}
            readOnly={readOnly}
            onPromptSelect={slots.promptAsk ? setPromptSelected : undefined}
            onChange={onFormChange}
            onPromptChange={onPromptChange}
          />,
        )}
        {slots.promptAsk && !readOnly && (
          <PromptSelectAndAsk
            promptAsk={slots.promptAsk}
            prompt={prompt}
            selected={promptSelected}
          />
        )}
      </>
    ),
    capabilities: (
      <>
        {slots.capabilitiesTop}
        {fields(
          <>
            <CapabilitiesFields
              form={form}
              errors={errors}
              readOnly={readOnly}
              onChange={onFormChange}
            />
            {slots.draftMemory && (
              <DraftMemoryField
                value={slots.draftMemory.value}
                readOnly={readOnly}
                onChange={slots.draftMemory.onChange}
              />
            )}
          </>,
        )}
        {slots.capabilities}
      </>
    ),
    test: slots.test,
    history: slots.history,
  };
  return (
    <EditorWidthContext.Provider value={width}>
      <div data-agent-editor={width} className="min-w-0">
        {actions}
        {errors.form && (
          <p role="alert" className="m-0 mb-2 text-sm font-medium text-console-danger">
            {errors.form.join(" ")}
          </p>
        )}
        <p role="status" aria-live="polite" className="sr-only">
          {announce ?? ""}
        </p>
        <Tabs value={section} onValueChange={(v) => onSectionChange(v as EditorSection)}>
          <TabsList label="Agent editor">
            {EDITOR_SECTIONS.map((s) => (
              <TabsTrigger key={s} value={s} className={width === "column" ? "px-2 text-sm" : ""}>
                {SECTION_LABELS[s]}
              </TabsTrigger>
            ))}
          </TabsList>
          {EDITOR_SECTIONS.map((s) => (
            <TabsContent
              key={s}
              value={s}
              forceMount
              className="min-w-0 data-[state=inactive]:hidden"
            >
              {body[s]}
            </TabsContent>
          ))}
        </Tabs>
      </div>
    </EditorWidthContext.Provider>
  );
}
