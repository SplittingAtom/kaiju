# KOBE-858: pyarrow 25.0.1 -> 26.0.1 in the sandbox image (Dependabot #547)

- **Status:** in review
- **Branch / worktree:** `group-176-kobe-858-pyarrow26` in `../Kobe-g176`
- **Replaces:** Dependabot PR #547 (close it when this lands)
- **Migrations / endpoints:** none.

## What changed

- `images/sandbox/requirements.in`: `pyarrow==26.0.1`.
- `images/sandbox/requirements.txt`: relocked with only pyarrow allowed to move:
  `uv pip compile --no-header --generate-hashes --python-version 3.12 --unsafe-package debugpy -P pyarrow requirements.in`
  (the trailing "excluded: debugpy" comment uv prints was dropped, as in the committed file).
  Only the pyarrow entry and its hashes changed; pandas 3.1.1, NumPy 2.5.5 and DuckDB 1.5.6 resolve
  unchanged against it. debugpy stays out of the image (KOBE-464).
- `images/sandbox/test-image.sh`: new check "parquet round trip (pandas, pyarrow, duckdb)": pandas
  `to_parquet`/`read_parquet` (the data-analysis and charts skills' path) with nulls, a direct
  `pyarrow.parquet` read and write, and DuckDB `read_parquet` of the file pyarrow wrote.
- Licence files: `images/sandbox/third-party-licenses.json` refreshed from `collect-licenses.sh`
  through `inventory-cli image-report` (only the pyarrow version changed; its NOTICE text is
  identical), `THIRD_PARTY_LICENSES.md` and `NOTICE` regenerated, the `wheel-native-libs` row in
  `tools/license-check/inventory.yaml` names pyarrow 26.0.1.

## Breaking changes (Arrow 26.0.0 / 26.0.1 release notes) and what Kaiju did (ac-1)

| Upstream change                                                                                           | Effect on Kaiju                                                                                                                                                                      |
| --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Python 3.10 dropped; NumPy >= 2.0 required; pandas < 2.0.3 dropped                                        | None: the image has Python 3.12, NumPy 2.5.5, pandas 3.1.1.                                                                                                                          |
| Feather reader/writer deprecated (C++, GH-49231)                                                          | None: no Kaiju code, skill or guide page uses Feather.                                                                                                                               |
| Scalar/Array arithmetic dunders return `NotImplemented` for unsupported operand types (GH-49826)          | None in Kaiju code (no pyarrow scalar arithmetic). Agents' own code gets a `TypeError` instead of a pyarrow error in such cases.                                                     |
| Deprecated C++ Parquet APIs removed (GH-50750)                                                            | None: C++ only; the Python Parquet API Kaiju uses is unchanged.                                                                                                                      |
| Parquet reader limits schema nesting depth (GH-51238), rejects unsupported compression codecs (26.0.1)    | None for normal files; covered by the new round-trip check.                                                                                                                          |
| simdjson now required/bundled for Parquet; Thrift 0.24.0, Brotli 1.2.1, Boost/bzip2 updated in the bundle | Licences unchanged (all permissive, already covered by the Arrow NOTICE and the `wheel-native-libs` row); the wheel's NOTICE text is byte-identical to 25.0.1. No new inventory row. |

No Parquet writer default changed, so files written by agents and the built-in skills
(`data-analysis/scripts/sql.py --out x.parquet`, `_load.py`, `charts/scripts/chart.py`) read and write as before.

## Verification (ac-2)

- Image built on the remote Docker host: `docker build -f images/sandbox/Dockerfile -t kaiju-sandbox:g176 .`;
  `images/sandbox/test-image.sh kaiju-sandbox:g176`: 86 ok, 0 FAIL (includes the new Parquet check).
  Test image removed afterwards.
- `pnpm licenses:update`, `pnpm license:check` green (only the existing multidict pending warnings);
  `@kaiju/license-check` tests 86/86; prettier clean on the touched files.
- No TypeScript changed, so no typecheck or service suites are affected.

## User guide (ac-3)

No change needed. `docs/guide/for-agents/working-in-a-sandbox.md` and `docs/guide/files/notebooks.md`
list PyArrow without a version, and nothing an agent or member sees changed: same import, same
Parquet behaviour, Python 3.12 still supported. The `notebooks.md` note that PyArrow-stored string
column names are not offered for completion still holds (the bridge check is unchanged).

## Open

- ac-4: close Dependabot #547 when this PR lands (coordinator).
