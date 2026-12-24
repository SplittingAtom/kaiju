# KOBE-1049 part 2: dead code and unused libraries

- **Status:** in review (two PRs: web #1027; server and packages with this ledger and the report).
- **Branches / worktree:** `kobe-1049-prune-web` and `kobe-1049-prune` in `../Kobe-wt1049-prune`.
- **release-note: none.** Only code nobody calls is removed; nothing a member, admin or agent sees
  or can do changes. **Guide:** no change for the same reason (no route, label, tool or setting
  is touched).

## Output

`docs/reviews/dead-code-2027-01.md`: method, what was removed with evidence, what was kept and
why, and the uncertain list for Chris.

## Notes

- knip 6.57 does not run on the GSD VM (its oxc native binary needs AVX: "Illegal
  instruction"); knip 5.88.1 (ISC) via `npx`, not added as a dependency.
- No npm or Python dependency was found unused, so `pnpm licenses:update` and the image licence
  files have nothing to change, and image contents are unchanged apart from a few KB of JS.
- Part 1 (review) and part 3 (benchmarks) run in their own lanes.
