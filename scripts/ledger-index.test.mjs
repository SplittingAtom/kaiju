// KOBE-1051: the ledger index reads titles, statuses and merge state as documented.
import assert from "node:assert/strict";
import { test } from "node:test";

import { clean, mergedPrs, parseLedger, renderIndex, ticketOf } from "./ledger-index.mjs";

test("ticketOf reads KOBE-<N>.md and KOBE-<N>-<topic>.md only", () => {
  assert.equal(ticketOf("KOBE-12.md"), 12);
  assert.equal(ticketOf("KOBE-1049-review.md"), 1049);
  assert.equal(ticketOf("workspaces-lane.md"), null);
  assert.equal(ticketOf("KOBE-sso-review1.md"), null);
});

test("parseLedger takes the heading, the first Status line and the Branch", () => {
  const text =
    "# KOBE-7: Title here\n\n- **Status:** in review (PR #9)\n  more\n- **Branch / worktree:** `kobe-7-x` in `../wt7`\n";
  assert.deepEqual(parseLedger(text), {
    title: "KOBE-7: Title here",
    status: "in review (PR #9)",
    branch: "kobe-7-x",
  });
  assert.deepEqual(parseLedger("no heading"), { title: "", status: "", branch: null });
});

test("mergedPrs reads GitHub, merge-queue and early merge subjects", () => {
  const { byBranch, byTicket } = mergedPrs([
    "Merge pull request #12 from Org/kobe-7-x",
    "Merge pull request #13 from Org/group-2-kobe-8-and-kobe-9",
    "Merge #4: backup CLI (KOBE-3)",
    "Merge branch 'kobe-70-y' into main",
  ]);
  assert.deepEqual(byBranch.get("kobe-7-x"), [12]);
  assert.deepEqual(byTicket.get(7), [12]);
  assert.deepEqual(byTicket.get(8), [13]);
  assert.deepEqual(byTicket.get(9), [13]);
  assert.deepEqual(byTicket.get(3), [4]);
  assert.equal(byTicket.get(70), undefined);
});

test("renderIndex lists tickets by number with merge state, then the other ledgers", () => {
  const merged = mergedPrs([
    "Merge pull request #5 from Org/kobe-10-a",
    "Merge pull request #6 from Org/shared-branch",
  ]);
  const out = renderIndex(
    [
      { file: "KOBE-10.md", text: "# KOBE-10: Ten\n- **Status:** in review\n" },
      {
        file: "KOBE-2.md",
        text: "# KOBE-2: Two <b>\n- **Status:** in progress\n- **Branch:** `shared-branch`\n",
      },
      { file: "KOBE-3.md", text: "# KOBE-3: Three\n- **Status:** in progress\n" },
      { file: "lane.md", text: "# A lane\n- **Status:** done\n" },
    ],
    merged,
  );
  const lines = out.split("\n");
  const t = lines.filter((l) => /^- \[KOBE-[0-9]/.test(l));
  assert.deepEqual(t, [
    "- [KOBE-2](KOBE-2.md): Two &lt;b&gt; (merged #6)",
    "- [KOBE-3](KOBE-3.md): Three (ledger: in progress)",
    "- [KOBE-10](KOBE-10.md): Ten (merged #5)",
  ]);
  assert.ok(lines.includes("- [lane](lane.md): A lane (done)"));
  assert.ok(lines.includes("## Tickets (3)"));
});

test("clean keeps one line and caps its length", () => {
  assert.equal(clean("a\n  b"), "a b");
  assert.equal(clean("abcdefghij", 5), "abcd…");
});
