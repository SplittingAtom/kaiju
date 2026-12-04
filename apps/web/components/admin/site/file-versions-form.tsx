"use client";

import { useState, type FormEvent } from "react";
import { FILE_VERSION_RETENTION, putSiteSettings } from "../../../lib/admin/api/site/settings";
import { Button, ChoiceGroup, Field, TextInput } from "../../ui/console";
import { MutationStatus } from "../error-notice";
import { useMutation } from "../use-resource";

const { versions: V, days: D } = FILE_VERSION_RETENTION;

/** Whole numbers within the bounds; else the field's problem. */
function problem(text: string, bounds: { readonly min: number; readonly max: number }) {
  const n = Number(text);
  return /^[0-9]+$/.test(text) && n >= bounds.min && n <= bounds.max
    ? undefined
    : `A whole number from ${bounds.min} to ${bounds.max}.`;
}

/**
 * File version retention (KOBE-877, html-iteration HI5): per file, the newest N versions or those
 * younger than D days, whichever keeps more; versions of a member under a legal hold are kept. The
 * nightly retention pass applies a change; the server validates and audits it.
 */
export function FileVersionsForm({
  keepVersions,
  keepDays,
  onSaved,
}: {
  readonly keepVersions: number;
  readonly keepDays: number;
  readonly onSaved: () => void;
}) {
  const mutation = useMutation();
  const [versionsText, setVersionsText] = useState(String(keepVersions));
  const [daysText, setDaysText] = useState(String(keepDays));
  const versionsProblem = problem(versionsText, V);
  const daysProblem = problem(daysText, D);
  const unchanged = Number(versionsText) === keepVersions && Number(daysText) === keepDays;

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (versionsProblem !== undefined || daysProblem !== undefined) return;
    const done = await mutation.run(
      () =>
        putSiteSettings({
          fileVersionKeepVersions: Number(versionsText),
          fileVersionKeepDays: Number(daysText),
        }),
      (saved) =>
        `File versions are now kept for the newest ${saved.fileVersionKeepVersions ?? versionsText} per file or ${saved.fileVersionKeepDays ?? daysText} days, whichever keeps more.`,
    );
    if (done) onSaved();
  }

  return (
    <form onSubmit={onSubmit} aria-label="File version history">
      <ChoiceGroup legend="File version history" stacked className="my-4">
        <Field
          label="Versions kept per file"
          hint={`The newest versions of each file are kept whatever their age. ${V.min} to ${V.max}; the default is ${V.default}.`}
          error={versionsProblem}
        >
          <TextInput
            type="number"
            required
            className="w-28"
            min={V.min}
            max={V.max}
            step={1}
            value={versionsText}
            onChange={(e) => setVersionsText(e.target.value)}
          />
        </Field>
        <Field
          label="Days every version is kept"
          hint={`Versions younger than this are kept whatever their number. Older versions beyond the count above are deleted each night; versions of a member under a legal hold are kept. ${D.min} to ${D.max}; the default is ${D.default}.`}
          error={daysProblem}
        >
          <TextInput
            type="number"
            required
            className="w-28"
            min={D.min}
            max={D.max}
            step={1}
            value={daysText}
            onChange={(e) => setDaysText(e.target.value)}
          />
        </Field>
      </ChoiceGroup>
      <Button
        type="submit"
        variant="primary"
        disabled={
          mutation.pending ||
          unchanged ||
          versionsProblem !== undefined ||
          daysProblem !== undefined
        }
      >
        Save version history
      </Button>
      <MutationStatus error={mutation.error} notice={mutation.notice} />
    </form>
  );
}
