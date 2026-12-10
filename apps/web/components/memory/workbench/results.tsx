"use client";

import { useState } from "react";
import {
  LAYER_LABELS,
  LAYER_ORDER,
  SETTING_TEXT,
  VECTOR_STATUS_TEXT,
  VERDICT_LABELS,
  candidateOf,
  countBy,
  formatBytes,
  hiddenText,
  notPicked,
  type PreviewLayer,
  type PreviewResult,
  type Verdict,
} from "../../../lib/memory/workbench-api";
import { Button, EmptyState, Field, Notice, Section, Select } from "../../ui/console";
import { CandidateRow, type RowEditing } from "./candidate-row";
import { PICKED_HEADING } from "./ids";
import { NotesSection, RecallSection, RenderedBlock } from "./result-parts";

/**
 * A preview's answer (§5.3): what applied (agent setting, budget, query), the hidden count in a
 * shared view (MW-7), the vector status (MW-D2), then **Picked** in delivery order with the bytes
 * bar, **Not picked** with reason chips and filters, **Notes**, **Recall** and the rendered block.
 */
export function WorkbenchResults({
  result,
  editing,
  busy = false,
}: {
  readonly result: PreviewResult;
  readonly editing: RowEditing;
  /** The preview is running again: the old answer is dimmed and its actions are off. */
  readonly busy?: boolean;
}) {
  const hidden = hiddenText(result.hidden);
  const siteLayers = result.viewpoint === "site_layers";
  return (
    <div
      aria-label="Preview results"
      role="region"
      aria-busy={busy || undefined}
      className={busy ? "opacity-60" : undefined}
    >
      <fieldset disabled={busy} className="m-0 min-w-0 border-0 p-0">
        <Summary result={result} />
        {hidden !== null && (
          <Notice tone="info" role="status">
            <p>{hidden}</p>
          </Notice>
        )}
        <Notice tone={result.vectors.status === "used" ? "info" : "warn"} role="status">
          <p>
            {VECTOR_STATUS_TEXT[result.vectors.status]}
            {result.vectors.waited ? " (waited for it)" : ""}
          </p>
        </Notice>
        <Picked result={result} editing={editing} />
        <NotPicked result={result} editing={editing} />
        {!siteLayers && <NotesSection notes={result.notes} />}
        <RecallSection result={result} editing={editing} />
        <RenderedBlock rendered={result.rendered} />
        <Weights weights={result.weights} />
      </fieldset>
    </div>
  );
}

function Summary({ result }: { readonly result: PreviewResult }) {
  const b = result.budget;
  return (
    <ul aria-label="What applied" className="m-0 mb-3 list-none p-0 text-sm">
      <li>
        Agent&apos;s Memory setting: {SETTING_TEXT[result.agent.setting]}
        {result.agent.setting === "all" ? "" : " (Site Policy still applies)"}.
      </li>
      <li>
        Budget: {formatBytes(b.used)} of {formatBytes(b.bytes)}
        {b.overridden ? ` (for this preview only; the Site's is ${formatBytes(b.siteBytes)})` : ""}.
      </li>
      <li>
        {result.query.source === "message"
          ? `Started from your message, as its conversation is now${result.query.sticky > 0 ? ` (${result.query.sticky} given to the previous message count a little more)` : ""}.`
          : "A new conversation: the prompt alone."}
      </li>
      {result.heldCount > 0 && <li>{result.heldCount} held for the whole conversation.</li>}
    </ul>
  );
}

function Picked({
  result,
  editing,
}: {
  readonly result: PreviewResult;
  readonly editing: RowEditing;
}) {
  const b = result.budget;
  const notRead = Object.values(result.notRead).reduce((a, n) => a + (n ?? 0), 0);
  const groups = LAYER_ORDER.map((layer) => ({
    layer,
    rows: result.picked.filter((p) => p.layer === layer),
  })).filter((g) => g.rows.length > 0);
  return (
    <Section id={PICKED_HEADING} title={`Picked (${result.picked.length})`} level={3}>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span>
          Bytes used: {formatBytes(b.used)} of {formatBytes(b.bytes)}
        </span>
        <meter
          className="h-3 w-48"
          min={0}
          max={b.bytes}
          value={Math.min(b.used, b.bytes)}
          aria-label="Budget used"
        />
      </div>
      {(result.omittedCount > 0 || notRead > 0) && (
        <p className="m-0 mt-1 text-sm text-console-muted">
          {result.omittedCount > 0
            ? `${result.omittedCount} more could have been picked but did not fit. `
            : ""}
          {notRead > 0 ? `${notRead} more matched past the read limit and are not listed.` : ""}
        </p>
      )}
      {groups.length === 0 ? (
        <EmptyState title="Nothing picked.">
          No memory is given to the agent for this prompt. See Not picked for why.
        </EmptyState>
      ) : (
        groups.map((g) => (
          <ol
            key={g.layer}
            aria-label={`Picked: ${LAYER_LABELS[g.layer]}`}
            className="m-0 mt-2 flex list-none flex-col gap-2 p-0"
          >
            {g.rows.map((p) => (
              <CandidateRow
                key={p.item.id}
                item={p.item}
                layer={p.layer}
                bytes={p.bytes}
                candidate={candidateOf(result, p.item.id)}
                editing={editing}
              />
            ))}
          </ol>
        ))
      )}
    </Section>
  );
}

function NotPicked({
  result,
  editing,
}: {
  readonly result: PreviewResult;
  readonly editing: RowEditing;
}) {
  const all = notPicked(result);
  const [verdict, setVerdict] = useState<Verdict | "">("");
  const [layer, setLayer] = useState<PreviewLayer | "">("");
  const byVerdict = countBy(all, (c) => c.verdict);
  const byLayer = countBy(all, (c) => c.layer);
  const shown = all.filter(
    (c) => (verdict === "" || c.verdict === verdict) && (layer === "" || c.layer === layer),
  );
  return (
    <Section title={`Not picked (${all.length})`} level={3}>
      {all.length > 0 && (
        <>
          <ul aria-label="Reasons" className="m-0 mb-2 flex list-none flex-wrap gap-1 p-0">
            {[...byVerdict].map(([v, count]) => (
              <li key={v}>
                <Button
                  size="sm"
                  aria-pressed={verdict === v}
                  onClick={() => setVerdict(verdict === v ? "" : v)}
                >
                  {VERDICT_LABELS[v]} ({count})
                </Button>
              </li>
            ))}
          </ul>
          <form
            aria-label="Filter not picked"
            className="mb-2 flex flex-wrap gap-3"
            onSubmit={(e) => e.preventDefault()}
          >
            <Field label="Reason">
              <Select value={verdict} onChange={(e) => setVerdict(e.target.value as Verdict | "")}>
                <option value="">Every reason</option>
                {[...byVerdict].map(([v, count]) => (
                  <option key={v} value={v}>
                    {VERDICT_LABELS[v]} ({count})
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Layer">
              <Select value={layer} onChange={(e) => setLayer(e.target.value as PreviewLayer | "")}>
                <option value="">Every layer</option>
                {LAYER_ORDER.filter((l) => byLayer.has(l)).map((l) => (
                  <option key={l} value={l}>
                    {LAYER_LABELS[l]} ({byLayer.get(l)})
                  </option>
                ))}
              </Select>
            </Field>
          </form>
        </>
      )}
      {shown.length === 0 ? (
        <EmptyState title={all.length === 0 ? "Every memory read was picked." : "None match."}>
          {all.length === 0 ? "Nothing was left out." : "Change the filters to see more."}
        </EmptyState>
      ) : (
        <ul aria-label="Not picked" className="m-0 flex list-none flex-col gap-2 p-0">
          {shown.map((c) => (
            <CandidateRow
              key={c.item.id}
              item={c.item}
              layer={c.layer}
              candidate={c}
              editing={editing}
            />
          ))}
        </ul>
      )}
    </Section>
  );
}

function Weights({ weights }: { readonly weights: PreviewResult["weights"] }) {
  return (
    <details className="mt-6 text-sm">
      <summary className="cursor-pointer">How memories are ranked</summary>
      <p className="m-0 mt-1 text-console-muted">
        The weights are shown, not editable. Score = text rank + trigram × {weights["trigram"]} +
        recency × {weights["recency"]} (over {weights["recencyDays"]} days) + meaning ×{" "}
        {weights["vector"]}, plus {weights["preferenceBonus"]} for a personal preference and{" "}
        {weights["stickyBonus"]} for a memory the previous message got. Each place first gets{" "}
        {formatBytes(weights["laneFloorBytes"] ?? 0)} of the budget.
      </p>
    </details>
  );
}
