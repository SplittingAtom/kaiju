"use client";

import { useId } from "react";
import type { ManifestFields, PreviewItem, TeamAccess } from "../../../lib/skills/quick-setup-api";
import type { StagedChange } from "../../../lib/skills/quick-setup-staging";
import { Checkbox, Select, TextInput, Textarea } from "../../ui/console";
import { ACCESS_LABELS } from "./labels";

export interface PendingHandlers {
  readonly onAccess: (id: string, access: TeamAccess) => void;
  readonly onAcknowledge: (id: string, value: boolean) => void;
  readonly onManifest: (id: string, manifest: ManifestFields) => void;
}

const MANIFEST_FIELDS: readonly { key: keyof ManifestFields; label: string; long?: boolean }[] = [
  { key: "summary", label: "Summary", long: true },
  { key: "version", label: "Version" },
  { key: "license", label: "License" },
  { key: "changelog", label: "Changelog", long: true },
];

/** What a pending tile asks of the admin before Save: access, findings, a generated manifest. */
export function PendingFields({
  change,
  preview,
  handlers,
}: {
  readonly change: StagedChange;
  readonly preview: PreviewItem | undefined;
  readonly handlers: PendingHandlers;
}) {
  const uid = useId();
  if (!preview) return <p className="m-0 text-xs text-console-muted">Checking…</p>;
  if (preview.refusal || preview.verdict === "block") {
    return (
      <p role="alert" className="m-0 text-xs text-console-danger">
        Can&apos;t be placed: {preview.refusal?.message ?? "the scanner blocks this skill."}
      </p>
    );
  }
  const fields = change.manifest ?? preview.manifest?.fields ?? null;
  return (
    <div className="flex flex-col gap-2 text-sm">
      {change.to === "team" && (
        <div className="flex flex-col gap-1">
          <label htmlFor={`${uid}-access`} className="text-xs text-console-muted">
            Access for {change.tile.name}
          </label>
          <Select
            id={`${uid}-access`}
            value={change.access}
            aria-describedby={`${uid}-latest`}
            onChange={(e) => handlers.onAccess(change.id, e.target.value as TeamAccess)}
          >
            {(Object.keys(ACCESS_LABELS) as TeamAccess[]).map((a) => (
              <option key={a} value={a}>
                {ACCESS_LABELS[a]}
              </option>
            ))}
          </Select>
          <span id={`${uid}-latest`} className="text-xs text-console-muted">
            Tracks the latest version.
          </span>
        </div>
      )}
      {preview.verdict === "caution" && (
        <div>
          <ul className="m-0 mb-1 list-disc pl-4 text-xs">
            {preview.findings.map((f, i) => (
              <li key={`${f.rule}-${f.file}-${i}`}>
                {f.file}
                {f.line ? `:${f.line}` : ""}: {f.message}
              </li>
            ))}
          </ul>
          <Checkbox
            label="I've read these findings"
            checked={change.acknowledged}
            onChange={(e) => handlers.onAcknowledge(change.id, e.target.checked)}
          />
        </div>
      )}
      {change.to === "catalog" && preview.manifest?.generated && fields && (
        <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
          <legend className="text-xs text-console-muted">
            Generated kaiju.skill.yaml for {change.tile.name}
          </legend>
          {MANIFEST_FIELDS.map(({ key, label, long }) => {
            const id = `${uid}-${key}`;
            const common = {
              id,
              value: fields[key],
              onChange: (e: { target: { value: string } }) =>
                handlers.onManifest(change.id, { ...fields, [key]: e.target.value }),
            };
            return (
              <div key={key} className="flex flex-col gap-1">
                <label htmlFor={id} className="text-xs">
                  {label}
                </label>
                {long ? <Textarea rows={2} {...common} /> : <TextInput {...common} />}
              </div>
            );
          })}
        </fieldset>
      )}
    </div>
  );
}
