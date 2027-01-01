"use client";

import Link from "next/link";
import { useState } from "react";
import {
  SKILL_RESTORE_MAX,
  type BackedUpSkills,
  type RestoredSkill,
  type SkillRestoreResult,
} from "@kaiju/protocol";
import type { ApiResult } from "../../lib/api/client";
import {
  Button,
  Checkbox,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../ui/console";
import { MutationStatus } from "./error-notice";
import { useMutation } from "./use-resource";

/**
 * Skills back from a backup in git (KOBE-1195), for the Catalog's and a Workspace's backup alike:
 * the skills it holds, and the chosen ones as the admin's own drafts.
 */
export function RestoreSkills({
  load,
  restore,
}: {
  readonly load: () => Promise<ApiResult<BackedUpSkills>>;
  readonly restore: (names: readonly string[]) => Promise<ApiResult<SkillRestoreResult>>;
}) {
  const mutation = useMutation();
  const [found, setFound] = useState<BackedUpSkills | null>(null);
  const [chosen, setChosen] = useState<readonly string[]>([]);
  const [results, setResults] = useState<readonly RestoredSkill[]>([]);

  async function show() {
    await mutation.run(load, (r) => {
      setChosen([]);
      setFound(r);
      return null;
    });
  }
  async function bringBack() {
    await mutation.run(
      () => restore(chosen),
      (r) => {
        setResults(r.skills);
        setChosen([]);
        return null;
      },
    );
  }

  return (
    <div className="mt-6 max-w-3xl">
      <h3 className="m-0 text-sm font-semibold">Restore from the backup</h3>
      <p className="m-0 mb-2 mt-1 max-w-2xl text-sm text-console-muted">
        Brings skills back as your own drafts, from what the backup&apos;s branch holds now. Nothing
        is published until you save a draft and it passes the usual checks.
      </p>
      <Button size="sm" disabled={mutation.pending} onClick={() => void show()}>
        {found ? "Look again" : "Show the skills in the backup"}
      </Button>
      {found && (
        <>
          <Table caption="Skills in the backup" className="my-3">
            <TableHead>
              <TableRow>
                <TableHeader>Skill</TableHeader>
                <TableHeader>Version</TableHeader>
                <TableHeader>Description</TableHeader>
              </TableRow>
            </TableHead>
            <TableBody>
              {found.skills.map((s) => {
                const why = s.exists ? "A skill with this name is here already." : s.problem;
                const on = chosen.includes(s.name);
                return (
                  <TableRow key={s.name}>
                    <TableCell>
                      <Checkbox
                        label={s.name}
                        checked={on}
                        disabled={why !== null || (!on && chosen.length >= SKILL_RESTORE_MAX)}
                        onChange={() =>
                          setChosen(on ? chosen.filter((n) => n !== s.name) : [...chosen, s.name])
                        }
                      />
                    </TableCell>
                    <TableCell>{s.semver ?? "-"}</TableCell>
                    <TableCell>{why ?? s.description}</TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
          <Button
            size="sm"
            variant="primary"
            disabled={mutation.pending || chosen.length === 0}
            onClick={() => void bringBack()}
          >
            Restore as drafts
          </Button>
          <p className="m-0 mt-1 text-sm text-console-muted">
            Up to {SKILL_RESTORE_MAX} at a time.
          </p>
        </>
      )}
      {results.length > 0 && (
        <ul aria-label="Restored skills" className="my-3 pl-5 text-sm">
          {results.map((r) => (
            <li key={r.name}>
              {r.draftId !== null ? (
                <>
                  {r.name}:{" "}
                  <Link href={`/me/skills/drafts/${encodeURIComponent(r.draftId)}`}>
                    open the draft
                  </Link>
                </>
              ) : (
                <>
                  {r.name} was not restored: {r.message}
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      <MutationStatus error={mutation.error} notice={mutation.notice} />
    </div>
  );
}
