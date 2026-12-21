"use client";

import { useState } from "react";
import type { ApiError } from "../../../lib/api/client";
import {
  DRY_RUN_REQUEST_MAX,
  DRY_RUN_TOOLS_MAX,
  dryRunAgent,
  type DryRunOutcome,
  type DryRunResult,
} from "../../../lib/agents/scenarios-api";
import { ErrorNotice } from "../../admin/error-notice";
import { Button, Field, Section, Textarea, TextInput } from "../../ui/console";

export const DRY_RUN_LABELS: Readonly<Record<DryRunOutcome, string>> = {
  allowed: "Allowed",
  would_ask: "Would ask",
  refused: "Refused",
  depends_on_arguments: "Depends on its arguments",
};

/** "What if it called…": tool names, comma or space separated, at most 20. */
export function toolNames(text: string): string[] {
  return [...new Set(text.split(/[\s,]+/).filter((t) => t !== ""))].slice(0, DRY_RUN_TOOLS_MAX);
}

/**
 * The dry run (KOBE-1039, spec 5.8, AB-6) in the Test section: a sample request, and which tools
 * the saved draft would call for it, each **Allowed**, **Would ask** or **Refused** by the policy
 * engine with its reason, as if the member ran it here. Nothing runs: one model call, billed to the
 * member, and an audit line with the tool names. **What if it called…** checks named tools too.
 */
export function DryRunPanel({
  teamId,
  agentId,
  dirty,
}: {
  readonly teamId: string;
  readonly agentId: string;
  /** The form holds unsaved edits: the dry run uses the saved draft. */
  readonly dirty: boolean;
}) {
  const [request, setRequest] = useState("");
  const [tools, setTools] = useState("");
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<DryRunResult | null>(null);
  const [error, setError] = useState<ApiError | null>(null);

  const run = async () => {
    setPending(true);
    setError(null);
    const res = await dryRunAgent(teamId, agentId, request.trim(), toolNames(tools));
    setPending(false);
    if (res.ok) setResult(res.data);
    else {
      setResult(null);
      setError(res.error);
    }
  };

  return (
    <Section
      id="agent-dry-run-heading"
      title="Dry run"
      level={3}
      description={`Which tools the draft${dirty ? " as last saved" : ""} would call for a request, and whether each would be allowed, would ask or be refused. Nothing runs; the one model call counts toward your budget.`}
    >
      <form
        className="flex flex-col gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (request.trim() !== "") void run();
        }}
      >
        <Field label="Sample request">
          <Textarea
            rows={3}
            maxLength={DRY_RUN_REQUEST_MAX}
            value={request}
            onChange={(e) => setRequest(e.target.value)}
          />
        </Field>
        <Field
          label="What if it called…"
          hint="Optional: tool names to check as well, comma separated."
        >
          <TextInput value={tools} onChange={(e) => setTools(e.target.value)} />
        </Field>
        <div>
          <Button type="submit" size="sm" disabled={pending || request.trim() === ""}>
            {pending ? "Checking…" : "Dry run"}
          </Button>
        </div>
      </form>
      {error && <ErrorNotice error={error} />}
      {result && (
        <div role="status" className="my-3 text-sm">
          <p className="m-0">
            Revision {result.rev} on {result.model}, approval mode {result.approvalMode}. Nothing
            ran.
          </p>
          {result.calls.length === 0 ? (
            <p className="m-0">It would call no tools for this request.</p>
          ) : (
            <ul className="m-0 ps-4">
              {result.calls.map((c, i) => (
                <li key={`${c.tool}:${i}`}>
                  <span className="font-medium">{c.tool}</span>: {DRY_RUN_LABELS[c.outcome]}
                  {c.reason ? `. ${c.reason}` : ""}
                  {c.from === "asked" ? " (you asked about it)" : ""}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </Section>
  );
}
