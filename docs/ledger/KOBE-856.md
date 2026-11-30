# KOBE-856: duckdb 1.5.6 → 2.0.1 in the sandbox image (Dependabot #716)

- **Branch / worktree:** `group-173-kobe-856-duckdb2` in `../Kobe-g173` (not pushed; the coordinator lands it)
- **Closing the PR:** after merge, close Dependabot #716 as superseded. Its lock was not used: it added `debugpy`
  (which the image leaves out on purpose, KOBE-464) and listed every duckdb hash twice.

## Bump

- `images/sandbox/requirements.in`: `duckdb==2.0.1`.
- `images/sandbox/requirements.txt`: regenerated with
  `uv pip compile --generate-hashes --python-version 3.12 --unsafe-package debugpy --no-header -P duckdb requirements.in`
  (the trailing "excluded: debugpy" note dropped, as before). Only the duckdb entry changed: 2.0 ships one `abi3`
  wheel per platform for Python >= 3.12, so the entry has 15 hashes where 1.5.6 had 35.
- Licences: `images/sandbox/third-party-licenses.json` refreshed from `collect-licenses.sh` on the built image and
  `image-report` (only the duckdb version changed; still MIT), then `pnpm licenses:update` (THIRD_PARTY_LICENSES.md;
  NOTICE unchanged). `pnpm license:check` passes.

## Breaking changes (ac-1)

Sources: duckdb-python v2.0.0 and v2.0.1 release notes (GitHub releases), DuckDB engine v2.0.0 release.

| Change in 2.0                                                                                                                                                                                      | Effect on Kaiju                                                                                                                                                                                                                                                                                                                |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `fetchone()`, `fetchmany()`, `fetch_df_chunk()`, `execute()` removed from relations (`duckdb.sql(...)`)                                                                                            | **Broke** `test-image.sh` "duckdb queries" (`duckdb.sql("select 42").fetchone()`). Changed to `.fetchall()[0][0]`. Agents' own code using this idiom will fail; documented in the agents' guide.                                                                                                                               |
| `con.execute()` streams; an unfinished result blocks other work on the connection (`ResourceInUseException`) until read to the end, `con.complete()` or `con.abort()`                              | Kaiju's `data-analysis/scripts/sql.py` registers its tables first and reads with `.df()` (reads to the end), so it is unaffected (image check passes). Verified in the image that a `fetchone()` on an `execute()` result leaves the connection blocked. Documented for agents (read to the end, `complete()`, or `cursor()`). |
| `fetch_arrow_table`, `fetch_record_batch`, `arrow(n)`, `pl()` removed from `con.execute()` results; use `con.sql(q).to_arrow_table()`                                                              | No Kaiju code uses them. New image check covers `con.sql(...).to_arrow_table()`; documented for agents. (polars is not in the image.)                                                                                                                                                                                          |
| A bare string in a relation expression is a value, not a column name                                                                                                                               | No Kaiju code uses the expression API. Documented for agents (`duckdb.ColumnExpression("name")`).                                                                                                                                                                                                                              |
| Python 3.10 dropped; abi3 wheels from 3.12                                                                                                                                                         | Image is Python 3.12: no change (fewer wheel hashes in the lock).                                                                                                                                                                                                                                                              |
| `import duckdb` no longer opens the default database                                                                                                                                               | None (nothing relies on it).                                                                                                                                                                                                                                                                                                   |
| `write_csv`/`write_parquet` with `overwrite=False` refuse an existing file; `Decimal("1E+2")` now 100; dict→STRUCT exact keys; NaN kept in nested values; masked numpy arrays read with their mask | No Kaiju code uses these; agent-visible only as corrected behaviour, not documented separately.                                                                                                                                                                                                                                |
| `con.sql()` of DDL/DML returns a relation instead of `None`; `str(rel)` runs the query                                                                                                             | None.                                                                                                                                                                                                                                                                                                                          |
| Engine 2.0 storage                                                                                                                                                                                 | Kaiju persists no DuckDB database files. Agents' own `.duckdb` files in `/workspace` written by 1.5: checked on the build host that a database written by duckdb 1.5.6 opens, reads and takes writes in the 2.0.1 image. (Files written by 2.0 are not meant for 1.x; the image only moves forward.)                           |
| 2.0.1: TIMESTAMPTZ converted through `zoneinfo`, not `pytz`                                                                                                                                        | None.                                                                                                                                                                                                                                                                                                                          |

## Tests (ac-2)

- New `test-image.sh` check "duckdb 2: DataFrame, Arrow and Parquet paths": registered DataFrame through
  `execute().df()`, `con.sql(...).to_arrow_table()`, a Parquet `COPY` and `read_parquet` round trip, version 2.x.
- Image built on the remote amd64 host (`docker build -f images/sandbox/Dockerfile`), `images/sandbox/test-image.sh`:
  86 checks passed (the first run failed only the old `fetchone` check, fixed above). The Kaiju skills check runs
  `data-analysis/scripts/sql.py` offline and passed. Test image removed afterwards.
- `@kaiju/guide` tests green (33); `pnpm license:check` green. No TypeScript changed, so no typecheck impact.

## User guide (ac-3)

Evaluated `docs/guide/for-agents/working-in-a-sandbox.md`, `docs/guide/files/notebooks.md`, and the built-in
skills that mention DuckDB (`data-analysis`, `skill-creator` writing guide). No page shows package versions, but the
1.x → 2.x API changes are visible to agents writing Python, so `working-in-a-sandbox.md` (served in `/llms.txt`,
`/llms-full.txt`) now says DuckDB is version 2 and lists the four differences agents are most likely to hit
(relation `fetchone`, the open `execute()` result blocking the connection, Arrow via `con.sql`, bare strings as values).
The member-facing notebooks page only names DuckDB; no change. The skills' instructions use only paths that still work.

## Open

- ac-4: close Dependabot #716 after merge (coordinator).
