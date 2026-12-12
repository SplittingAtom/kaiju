import {
  CONTEXT_STARTER_LABEL_MAX,
  CONTEXT_STARTER_PROMPT_MAX,
  CONTEXT_STARTERS_MAX,
  type ContextStarterChip,
} from "@kaiju/protocol";
import {
  clipText,
  promptName,
  shownName,
  type ArtifactMeta,
  type ColumnMeta,
  type FileCategory,
} from "./artifact-meta.js";

/**
 * Template chips (KOBE-1001, spec smart-starters 7.3 "Template rules", CS-1): deterministic, free,
 * from names, kinds, file types and (once known) columns. At most four, in this order: one
 * combined chip when two or more artifacts share a kind, then each artifact's own chips taken in
 * turn (first chip of each artifact, then second, ...), so every attachment gets one early.
 * Labels name things as plain text (clipped to 40 characters); prompts hold names only inside
 * backticks after the name screen.
 */

type Phrase = readonly [label: string, prompt: string];

const NUMERIC = /int|float|double|decimal|numeric|number|real|money|serial/iu;
const DATE = /date|time/iu;
const TEXT = /char|text|string|enum|uuid/iu;

function columnOf(columns: readonly ColumnMeta[], test: RegExp): ColumnMeta | undefined {
  return columns.find((c) => test.test(c.type));
}

function tablePhrases(a: Extract<ArtifactMeta, { kind: "table" | "view" | "item" }>): Phrase[] {
  const n = shownName(a.name);
  const p = promptName(a.name);
  if (a.kind === "item") {
    return [
      [`What is in ${n}?`, `What is in ${p}? Summarise it.`],
      [`Summarise ${n}`, `Summarise ${p} in five bullets.`],
    ];
  }
  const out: Phrase[] = [[`Describe the columns of ${n}`, `Describe the columns of ${p}.`]];
  const columns = a.columns ?? [];
  const numeric = columnOf(columns, NUMERIC);
  const date = columns.find((c) => DATE.test(c.type) && c !== numeric);
  const text = columns.find((c) => TEXT.test(c.type) && !DATE.test(c.type));
  if (numeric && date) {
    out.push([
      `Chart ${shownName(numeric.name)} by ${shownName(date.name)} from ${n}`,
      `Chart ${promptName(numeric.name)} by ${promptName(date.name)} from ${p}.`,
    ]);
  }
  if (numeric && text) {
    out.push([
      `Which ${shownName(text.name)} has the highest ${shownName(numeric.name)} in ${n}?`,
      `Which ${promptName(text.name)} has the highest ${promptName(numeric.name)} in ${p}?`,
    ]);
  }
  out.push([`Show the first 20 rows of ${n}`, `Show the first 20 rows of ${p}.`]);
  return out;
}

const FILE_PHRASES: Readonly<Record<FileCategory, (n: string, p: string) => Phrase[]>> = {
  tabular: (n, p) => [
    [`Summarise ${n} and flag odd values`, `Summarise ${p} and flag any odd values.`],
    [`Chart the main trend in ${n}`, `Chart the main trend in ${p}.`],
  ],
  document: (n, p) => [
    [`Summarise ${n} in five bullets`, `Summarise ${p} in five bullets.`],
    [`List the action items in ${n}`, `List the action items in ${p}.`],
  ],
  image: (n, p) => [
    [`Describe ${n}`, `Describe ${p}.`],
    [`Extract the text from ${n}`, `Extract the text from ${p}.`],
  ],
  code: (n, p) => [
    [`Explain what ${n} does`, `Explain what ${p} does.`],
    [`Find bugs in ${n}`, `Find bugs in ${p}.`],
  ],
  other: (n, p) => [[`What is in ${n}?`, `What is in ${p}?`]],
};

function phrasesOf(a: ArtifactMeta): Phrase[] {
  if (a.kind !== "file") return tablePhrases(a);
  return FILE_PHRASES[a.category](shownName(a.name), promptName(a.name));
}

/** What "the same kind" means for a combined chip: tables and views join; files compare. */
function groupOf(a: ArtifactMeta): string | undefined {
  if (a.kind === "table" || a.kind === "view") return "table";
  if (a.kind === "file" && (a.category === "tabular" || a.category === "document"))
    return `file:${a.category}`;
  return undefined;
}

function combined(artifacts: readonly ArtifactMeta[]): Phrase | undefined {
  const groups = new Map<string, ArtifactMeta[]>();
  for (const a of artifacts) {
    const g = groupOf(a);
    if (g !== undefined) groups.set(g, [...(groups.get(g) ?? []), a]);
  }
  for (const [g, members] of groups) {
    const [x, y] = members;
    if (!x || !y) continue;
    return g === "table"
      ? [
          `Join ${shownName(x.name)} and ${shownName(y.name)} and summarise the result`,
          `Join ${promptName(x.name)} and ${promptName(y.name)} and summarise the result.`,
        ]
      : [
          `Compare ${shownName(x.name)} and ${shownName(y.name)}`,
          `Compare ${promptName(x.name)} and ${promptName(y.name)}.`,
        ];
  }
  return undefined;
}

const chipOf = ([label, prompt]: Phrase): ContextStarterChip => ({
  label: clipText(label, CONTEXT_STARTER_LABEL_MAX),
  prompt: clipText(prompt, CONTEXT_STARTER_PROMPT_MAX),
});

/** The template chips of an attachment set, in the member's order (CS-1, CS-6). */
export function templateChips(artifacts: readonly ArtifactMeta[]): ContextStarterChip[] {
  const out: ContextStarterChip[] = [];
  const seen = new Set<string>();
  const add = (phrase: Phrase) => {
    const chip = chipOf(phrase);
    const key = chip.label.toLowerCase();
    if (out.length >= CONTEXT_STARTERS_MAX || seen.has(key)) return;
    seen.add(key);
    out.push(chip);
  };
  const both = combined(artifacts);
  if (both) add(both);
  const lists = artifacts.map(phrasesOf);
  const longest = Math.max(0, ...lists.map((l) => l.length));
  for (let i = 0; i < longest && out.length < CONTEXT_STARTERS_MAX; i += 1) {
    for (const list of lists) {
      const phrase = list[i];
      if (phrase) add(phrase);
    }
  }
  return out;
}
