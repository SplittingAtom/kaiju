"use client";

import { useEffect, useRef, useState } from "react";
import type { ApiError } from "../../../lib/api/client";
import { appendCases } from "../../../lib/skills/case-suggestions";
import {
  estimateTriggerTest,
  promptsOf,
  runTriggerTest,
  TRIGGER_MAX_PROMPTS,
  TRIGGER_PROMPT_MAX_CHARS,
  triggerEstimateText,
  triggerSummary,
  type TriggerTestEstimate,
  type TriggerTestOutcome,
} from "../../../lib/skills/trigger-test-api";
import { useTeamAccess } from "../../admin/console-context";
import {
  Badge,
  Button,
  Field,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Textarea,
} from "../../ui/console";
import { addCases, addedText, NOT_A_LIST } from "../add-cases";
import type { DraftEditor } from "../use-draft-editor";
import { ActionError } from "./action-error";

/** Quiet time after the last keystroke or edit before the estimate is read again. */
export const TRIGGER_ESTIMATE_DEBOUNCE_MS = 500;
const STALE =
  "The draft or the prompts changed since the estimate. Review the new estimate and click Run trigger test again.";

const slug = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/g, "") || "trigger";

/**
 * The trigger test (KOBE-964, spec skill-builder SB-13, §6.5): which prompts the description
 * would fire. The member's should-trigger prompts and near misses, or none and Kaiju writes them;
 * the estimate is shown before Run, and what runs is what was estimated (a draft or prompt list
 * that moved on shows the new estimate first). The result can go to evals/cases.yaml.
 */
export function TriggerTest({ editor }: { readonly editor: DraftEditor }) {
  const teamId = useTeamAccess().team.id;
  const { draft } = editor;
  const [should, setShould] = useState("");
  const [nearMiss, setNearMiss] = useState("");
  const prompts = promptsOf(should, nearMiss);
  const tooMany = prompts.length > TRIGGER_MAX_PROMPTS;
  const longIn = (want: boolean) =>
    prompts.some((p) => p.shouldTrigger === want && p.prompt.length > TRIGGER_PROMPT_MAX_CHARS);
  const LONG = `Each prompt is at most ${TRIGGER_PROMPT_MAX_CHARS} characters.`;
  const tooLong = longIn(true) || longIn(false);
  const invalid = tooMany || tooLong;
  // The estimate is for these exact prompts; Run waits for the estimate of what is typed now.
  const key = JSON.stringify(prompts);
  const [estimate, setEstimate] = useState<TriggerTestEstimate | null>(null);
  const [estimateKey, setEstimateKey] = useState<string | null>(null);
  const [estimateError, setEstimateError] = useState<ApiError | null>(null);
  const [reads, setReads] = useState(0);
  const [running, setRunning] = useState(false);
  const [stale, setStale] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [outcome, setOutcome] = useState<TriggerTestOutcome | null>(null);
  const [status, setStatus] = useState("");
  const staleRef = useRef<HTMLParagraphElement>(null);
  const runningRef = useRef(false);

  useEffect(() => {
    if (invalid) return undefined;
    let live = true;
    const timer = setTimeout(() => {
      void estimateTriggerTest(teamId, draft.id, JSON.parse(key) as typeof prompts).then((res) => {
        if (!live) return;
        setEstimate(res.ok ? res.data : null);
        setEstimateKey(res.ok ? key : null);
        setEstimateError(res.ok ? null : res.error);
      });
    }, TRIGGER_ESTIMATE_DEBOUNCE_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [teamId, draft.id, draft.rev, key, invalid, reads]);

  useEffect(() => {
    if (stale) staleRef.current?.focus();
  }, [stale]);

  async function run() {
    if (runningRef.current || !estimate || estimateKey !== key) return;
    runningRef.current = true;
    setRunning(true);
    setError(null);
    setStale(false);
    setStatus("Running the trigger test…");
    try {
      await editor.flush();
      const res = await runTriggerTest(teamId, draft.id, estimate, prompts);
      if (res.ok) {
        setOutcome(res.data);
        setStatus(`Trigger test done. ${triggerSummary(res.data.results)}`);
      } else if (res.error.code === "estimate_stale") {
        const fresh = res.error.details?.estimate as TriggerTestEstimate | undefined;
        if (fresh) {
          setEstimate(fresh);
          setEstimateKey(key);
        } else setReads((n) => n + 1);
        setStale(true);
        setStatus("");
      } else {
        setError(res.error);
        setStatus("");
      }
    } finally {
      runningRef.current = false;
      setRunning(false);
    }
  }

  async function toCases() {
    if (!outcome) return;
    setError(null);
    const added = await addCases(teamId, editor, (current, taken) => {
      const used = new Set(taken);
      const cases = outcome.results.map((r) => {
        const base = `${r.shouldTrigger ? "trigger" : "near-miss"}-${slug(r.prompt)}`;
        let id = base;
        for (let n = 2; used.has(id); n += 1) id = `${base}-${n}`;
        used.add(id);
        return { id, prompt: r.prompt, triggers: r.shouldTrigger };
      });
      return appendCases(current, cases);
    });
    if (added.ok)
      setStatus(
        `${addedText(editor, `${outcome.results.length} trigger cases`, true)} Run evals to check them in real runs.`,
      );
    else if ("notAList" in added) setError({ status: 0, code: "not_a_list", message: NOT_A_LIST });
    else setError(added.error);
  }

  const edit = () => {
    if (!outcome) return;
    const lines = (want: boolean) =>
      outcome.results
        .filter((r) => r.shouldTrigger === want)
        .map((r) => r.prompt)
        .join("\n");
    setShould(lines(true));
    setNearMiss(lines(false));
  };

  return (
    <section aria-labelledby="trigger-test-heading" className="flex flex-col gap-2">
      <h3 id="trigger-test-heading" className="m-0 text-sm font-semibold">
        Trigger test
      </h3>
      <p className="m-0 text-sm text-console-muted">
        Checks which prompts the description would fire. Leave both boxes empty and Kaiju writes
        prompts that should trigger the skill and near misses that should not.
      </p>
      <Field
        label="Should trigger (one prompt per line)"
        error={
          tooMany
            ? `At most ${TRIGGER_MAX_PROMPTS} prompts in all.`
            : longIn(true)
              ? LONG
              : undefined
        }
      >
        <Textarea value={should} rows={3} onChange={(e) => setShould(e.target.value)} />
      </Field>
      <Field
        label="Near misses (one prompt per line)"
        error={!tooMany && longIn(false) ? LONG : undefined}
      >
        <Textarea value={nearMiss} rows={3} onChange={(e) => setNearMiss(e.target.value)} />
      </Field>
      {estimate && !invalid && (
        <p className="m-0 text-sm" id="trigger-test-estimate">
          {triggerEstimateText(estimate)}, from your budget.
        </p>
      )}
      <p role="status" className="m-0 text-sm text-console-muted">
        {estimateError && !invalid ? `No estimate right now: ${estimateError.message}` : ""}
      </p>
      <div>
        <Button
          size="sm"
          variant="primary"
          disabled={running || !estimate || estimateKey !== key || invalid}
          aria-describedby={estimate ? "trigger-test-estimate" : undefined}
          onClick={() => void run()}
        >
          Run trigger test
        </Button>
      </div>
      {stale && (
        <p ref={staleRef} role="alert" tabIndex={-1} className="m-0 text-sm">
          {STALE}
        </p>
      )}
      {error && <ActionError error={error} />}
      <p role="status" className="m-0 text-sm">
        {status}
      </p>
      {outcome && (
        <>
          <Table caption={`Trigger test on ${outcome.model}`}>
            <TableHead>
              <TableRow>
                <TableHeader>Prompt</TableHeader>
                <TableHeader>Should trigger</TableHeader>
                <TableHeader>Would trigger</TableHeader>
                <TableHeader>Why</TableHeader>
              </TableRow>
            </TableHead>
            <TableBody>
              {outcome.results.map((r, i) => (
                <TableRow key={`${i}:${r.prompt}`}>
                  <TableCell>{r.prompt}</TableCell>
                  <TableCell>{r.shouldTrigger ? "Yes" : "No"}</TableCell>
                  <TableCell>
                    {r.triggers ? "Yes" : "No"}
                    {r.shouldTrigger !== r.triggers && (
                      <>
                        {" "}
                        <Badge tone="failed">{r.shouldTrigger ? "Missed" : "False trigger"}</Badge>
                      </>
                    )}
                  </TableCell>
                  <TableCell>{r.reason}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={edit}>
              Edit these prompts
            </Button>
            <Button size="sm" onClick={() => void toCases()}>
              Add as eval cases
            </Button>
          </div>
        </>
      )}
    </section>
  );
}
