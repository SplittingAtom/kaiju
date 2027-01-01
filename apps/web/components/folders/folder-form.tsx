"use client";

import { useState, type FormEvent } from "react";
import type { ProjectEditAccess } from "@kaiju/protocol";
import type { FolderInput } from "../../lib/folders/api";
import { DESCRIPTION_MAX, NAME_MAX } from "../projects/project-form";
import { Button, Field, Select, TextInput } from "../ui/console";

/** Who reads a folder (section 4), shown where folders are created. */
export const FOLDER_AUDIENCE_HINT =
  "Everyone in the workspace can read a shared folder. Confidential files belong in a separate workspace or in My files.";

export const EDIT_ACCESS_LABELS: Readonly<Record<ProjectEditAccess, string>> = {
  contributors: "Workspace admins and contributors",
  chosen: "Only people I choose",
};

export const EMPTY_FOLDER: FolderInput = { name: "", description: "", editAccess: "contributors" };

/** Who can edit (SF3). */
export function EditAccessField({
  value,
  disabled = false,
  onChange,
}: {
  readonly value: ProjectEditAccess;
  readonly disabled?: boolean;
  readonly onChange: (value: ProjectEditAccess) => void;
}) {
  return (
    <Field
      label="Who can edit"
      hint="Editing is adding, changing and deleting files. Owners and workspace admins always can."
    >
      <Select
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value as ProjectEditAccess)}
      >
        {Object.entries(EDIT_ACCESS_LABELS).map(([id, label]) => (
          <option key={id} value={id}>
            {label}
          </option>
        ))}
      </Select>
    </Field>
  );
}

/** Name and description; `withAccess` (creating) also asks who can edit. */
export function FolderForm({
  initial,
  submitLabel,
  withAccess = false,
  disabled = false,
  pending,
  onSubmit,
}: {
  readonly initial: FolderInput;
  readonly submitLabel: string;
  readonly withAccess?: boolean;
  /** Shows the values read-only. */
  readonly disabled?: boolean;
  readonly pending: boolean;
  readonly onSubmit: (input: FolderInput) => void;
}) {
  const [draft, setDraft] = useState(initial);
  const set = (change: Partial<FolderInput>) => setDraft((d) => ({ ...d, ...change }));
  const name = draft.name.trim();
  const unchanged = name === initial.name && draft.description === initial.description;

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!disabled && name !== "") onSubmit({ ...draft, name });
  }

  return (
    <form aria-label="Folder settings" onSubmit={submit} className="my-4 flex flex-col gap-3">
      <Field label="Name">
        <TextInput
          value={draft.name}
          maxLength={NAME_MAX}
          required
          readOnly={disabled}
          className="read-only:bg-console-panel"
          onChange={(e) => set({ name: e.target.value })}
        />
      </Field>
      <Field label="Description">
        <TextInput
          value={draft.description}
          maxLength={DESCRIPTION_MAX}
          readOnly={disabled}
          className="read-only:bg-console-panel"
          onChange={(e) => set({ description: e.target.value })}
        />
      </Field>
      {withAccess && (
        <EditAccessField value={draft.editAccess} onChange={(editAccess) => set({ editAccess })} />
      )}
      {!disabled && (
        <div>
          <Button type="submit" variant="primary" disabled={pending || unchanged || name === ""}>
            {submitLabel}
          </Button>
        </div>
      )}
    </form>
  );
}
