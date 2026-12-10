"use client";

import type { Eligibility, PreviewCandidate } from "../../../lib/memory/workbench-api";
import { visible } from "../../../lib/security/visible";

const ELIGIBLE: Readonly<Record<Eligibility, string>> = {
  pinned: "pinned",
  keyword: "words matched",
  meaning: "close in meaning",
  preference: "a personal preference",
};

const n = (x: number) => (Math.round(x * 1000) / 1000).toString();

/**
 * One candidate's Details (MW-10): why it may count at all, the words of the prompt it matched,
 * and the ranking's parts with their weights applied (shown, never editable: MW-12).
 */
export function ScoreDetails({ candidate }: { readonly candidate: PreviewCandidate }) {
  const s = candidate.score;
  const v = s?.vector;
  const rows: readonly (readonly [string, string])[] = s
    ? [
        ["Words (text rank)", n(s.textRank)],
        ["Spelling (trigram × 0.3)", `${n(s.trigram)} → ${n(s.trigramWeighted)}`],
        ["Recency (× 0.1)", `${n(s.recency)} → ${n(s.recencyWeighted)}`],
        [
          "Meaning (× 2)",
          v
            ? `similarity ${n(v.similarity)} against the best ${n(v.best)} (rank ${v.rank + 1}) → ${n(v.weighted)}`
            : "not compared",
        ],
        ["Personal preference bonus", n(s.preferenceBonus)],
        ["Given to the previous message (sticky)", n(s.stickyBonus)],
        ["Score", n(s.total)],
      ]
    : [];
  return (
    <div className="mt-2 rounded-md bg-console-panel p-2 text-sm">
      <p className="m-0">
        {candidate.eligibleBy.length > 0
          ? `Can be picked because: ${candidate.eligibleBy.map((e) => ELIGIBLE[e]).join(", ")}.`
          : "Nothing makes it eligible: no word of the prompt matched and it is not close in meaning."}
      </p>
      <p className="m-0 mt-1">
        {candidate.matchedWords.length > 0
          ? `Matched words: ${candidate.matchedWords.map((w) => visible(w)).join(", ")}.`
          : "No word of the prompt matched."}
      </p>
      {s ? (
        <dl className="m-0 mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-0.5">
          {rows.map(([label, value]) => (
            <div key={label} className="contents">
              <dt className="text-console-muted">{label}</dt>
              <dd className="m-0">{value}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <p className="m-0 mt-1 text-console-muted">
          {candidate.layer === "policy"
            ? "Site Policy is given whole, before anything else, without a score."
            : "Not ranked: only active memories get a score."}
        </p>
      )}
    </div>
  );
}
