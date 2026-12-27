# KOBE-858: pyarrow 25.0.1 -> 26.0.1 in the sandbox image (Dependabot #547)

- **Status:** merged (PR #774)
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
  `pyarrow.parquet` read and write, and DuckDB `read_parquet` of the file pyarrow wrote. Review
  follow-up: "pyarrow S3FileSystem loads offline" constructs `pyarrow.fs.S3FileSystem(anonymous=True,
region="us-east-1")` (no request), so the split-out `libarrow_s3.so` must load and link.
- Licence files: `images/sandbox/third-party-licenses.json` refreshed from `collect-licenses.sh`
  through `inventory-cli image-report` (only the pyarrow version changed), `THIRD_PARTY_LICENSES.md`
  and `NOTICE` regenerated.
- **The wheel's bundle changed (review M1).** The pyarrow 26 wheel's `NOTICE.txt` is byte-identical
  to 25.0.1's, but its `LICENSE.txt` is not: Arrow 26 builds uriparser as an external dependency
  (GH-51007) and dropped uriparser's BSD-3-Clause section, while `libarrow.so.2600` still contains
  uriparser (`uriParse*` symbols; version 1.0.2 per Arrow's `cpp/thirdparty/versions.txt`).
  simdjson v4.6.4 (Apache-2.0 OR MIT) is newly linked (GH-50716), and S3 with the AWS SDK moved into
  the new `libarrow_s3.so.2600` (GH-50194). Everything stays inside the allowed family. What Kaiju
  changed:
  - New `pyarrow-uriparser` row in `tools/license-check/inventory.yaml` with uriparser 1.0.2's
    `COPYING.BSD-3-Clause` text in a new optional row field `notice:`, which `pnpm licenses:update`
    now renders into `NOTICE` (`handNotices()` in `tools/license-check/src/inventory/source.ts`,
    tested in `source.test.ts`; field documented in the inventory header and `docs/licensing.md`).
    uriparser's LGPL-2.1 test suite and Apache-2.0 fuzzers are not built into libarrow.
  - The `wheel-native-libs` reason now names pyarrow's statically linked dependencies (uriparser,
    simdjson, AWS SDK in libarrow_s3, gRPC, protobuf, Abseil, RE2, Thrift, zstd, lz4, snappy,
    brotli, bzip2, zlib, utf8proc, jemalloc, mimalloc, OpenTelemetry; each confirmed by symbols in
    the 26.0.1 cp312 manylinux wheel), and its stale versions are corrected to numpy 2.5.5 and
    pillow 13.0.0 (review L3).
  - Not done: reporting the dropped notice upstream to Arrow (optional, coordinator's call).

## Breaking changes (Arrow 26.0.0 / 26.0.1 release notes) and what Kaiju did (ac-1)

| Upstream change                                                                                                      | Effect on Kaiju                                                                                                                     |
| -------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Python 3.10 dropped (needs >= 3.11); NumPy >= 2.0 required (GH-48473); pandas < 2.0.3 dropped (GH-48808)             | None: the image has Python 3.12, NumPy 2.5.5, pandas 3.1.1.                                                                         |
| Feather reader/writer deprecated (C++, GH-49231)                                                                     | None: no Kaiju code, skill or guide page uses Feather.                                                                              |
| Scalar/Array arithmetic dunders return `NotImplemented` for unsupported operand types (GH-49826, filed as a bug fix) | None in Kaiju code (no pyarrow scalar arithmetic). Agents' own code gets a `TypeError` instead of a pyarrow error in such cases.    |
| Deprecated C++ Parquet APIs removed (GH-50750)                                                                       | None: C++ only; the Python Parquet API Kaiju uses is unchanged.                                                                     |
| Parquet reader limits schema nesting depth (apache/arrow#51239)                                                      | None for normal files; covered by the new round-trip check.                                                                         |
| 26.0.1: Parquet rejects unsupported compression codecs (GH-53518)                                                    | None: Kaiju and the skills write with the default codec; covered by the round-trip check.                                           |
| S3 and the AWS SDK split out into `libarrow_s3.so` (GH-50194)                                                        | No Kaiju code uses `pyarrow.fs`; agents' code may, so the new S3FileSystem image check covers the load. Licence row reason updated. |
| uriparser now an external dependency, its notice dropped from the wheel's LICENSE.txt (GH-51007)                     | Its BSD-3-Clause notice is carried into Kaiju's `NOTICE` from the new `pyarrow-uriparser` row (see above).                          |
| simdjson now required for Parquet (GH-50716); Thrift 0.24.0, Brotli 1.2.1, Boost/bzip2 updated in the bundle         | All permissive; named in the `wheel-native-libs` reason.                                                                            |

No Parquet writer default changed, so files written by agents and the built-in skills
(`data-analysis/scripts/sql.py --out x.parquet`, `_load.py`, `charts/scripts/chart.py`) read and write as before.

## Verification (ac-2)

- Image built on the remote Docker host: `docker build -f images/sandbox/Dockerfile -t kaiju-sandbox:g176 .`;
  `images/sandbox/test-image.sh kaiju-sandbox:g176`: 87 ok, 0 FAIL (includes the Parquet and S3 checks).
  Rebuilt after the review fixes; test image removed afterwards.
- `pnpm licenses:update`, `pnpm license:check` green (only the existing multidict pending warnings);
  `@kaiju/license-check` tests 88/88 and typecheck clean; prettier clean on the touched files.

## User guide (ac-3)

No change needed. `docs/guide/for-agents/working-in-a-sandbox.md` and `docs/guide/files/notebooks.md`
list PyArrow without a version, and nothing an agent or member sees changed: same import, same
Parquet behaviour, Python 3.12 still supported. The `notebooks.md` note that PyArrow-stored string
column names are not offered for completion still holds (the bridge check is unchanged).

## Open

- ac-4: close Dependabot #547 when this PR lands (coordinator).
