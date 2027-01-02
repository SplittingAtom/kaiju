"use client";

import { useId } from "react";
import { saveRulePattern } from "@kaiju/protocol";
import type { ApiResult } from "../../lib/api/client";
import { visible } from "../../lib/security/visible";
import { Field, Select } from "../ui/console";
import { ResourceView } from "./parts";
import { useResource } from "./use-resource";

/** A shared folder or directly saving project an allow rule can name (KOBE-1212). */
export interface SavePlaceOption {
  readonly id: string;
  readonly name: string;
  readonly kind: "folder" | "project";
}

const ALL = "all_folders";

/** The rule's `arg_pattern` for the choice; null: nothing chosen yet. */
export const savePattern = (choice: string) =>
  choice === "" ? null : saveRulePattern(choice === ALL ? ALL : { id: choice });

/**
 * What an allow rule for `save_shared_files` covers (KOBE-1212, Shared Folders AP2): every shared
 * folder, or one folder or project by its id. With what the Workspace gives up by it (SE3).
 */
export function SaveRuleField({
  load,
  value,
  onChange,
}: {
  readonly load: () => Promise<ApiResult<readonly SavePlaceOption[]>>;
  readonly value: string;
  readonly onChange: (choice: string) => void;
}) {
  const { state } = useResource(load);
  const hint = useId();
  return (
    <ResourceView state={state} label="shared folders">
      {(places) => {
        const group = (kind: SavePlaceOption["kind"], label: string) => {
          const options = places.filter((p) => p.kind === kind);
          return options.length === 0 ? null : (
            <optgroup label={label}>
              {options.map((p) => (
                <option key={p.id} value={p.id}>
                  {visible(p.name)}
                </option>
              ))}
            </optgroup>
          );
        };
        return (
          <div className="mb-4">
            <Field label="Agents may save to" required className="max-w-sm">
              <Select
                value={value}
                aria-describedby={hint}
                onChange={(e) => onChange(e.target.value)}
              >
                <option value="">Choose…</option>
                <option value={ALL}>All shared folders</option>
                {group("folder", "Only this shared folder")}
                {group("project", "Only this project")}
              </Select>
            </Field>
            <p id={hint} className="m-0 mt-1 max-w-prose text-sm text-console-muted">
              Agents in Auto mode then save there without anyone seeing the change first, where the
              member may edit. You give up part of a protection: text in a file an agent reads could
              make it copy something there that others then read. Scheduled runs still can&apos;t
              save, and deleting, renaming and moving always ask. For several folders, add a rule
              for each. All shared folders includes folders made later, but no projects.
            </p>
          </div>
        );
      }}
    </ResourceView>
  );
}
