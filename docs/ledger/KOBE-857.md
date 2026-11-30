# KOBE-857: pypdf 6.21.4 -> 7.1.1 in the sandbox image (Dependabot #656)

Branch `group-175-kobe-857-pypdf7` (from main 9fd42972).

## Changes

- `images/sandbox/requirements.in`: `pypdf==7.1.1`.
- `images/sandbox/requirements.txt`: relocked with
  `uv pip compile requirements.in -o requirements.txt --generate-hashes --unsafe-package debugpy --python-version 3.12 --python-platform x86_64-manylinux_2_28 --no-header -P pypdf`
  (uv's trailing "excluded packages" comment removed, as the file never had it). Only the pypdf
  entry changed; it now carries the wheel and sdist hashes. Dependabot's lock was not taken
  because it would add debugpy, which stays out of the image (KOBE-464). pypdf 7 has no new
  dependencies.
- `images/sandbox/test-image.sh`: new check "pypdf 7: read, split, merge, metadata, write"
  (reportlab-made PDF; `PdfReader`, `extract_text`, `PdfWriter.add_page/append/add_metadata/write`,
  re-read; DeprecationWarnings as errors; asserts version 7). The skill-script check already runs
  `pdf_text.py` and `pdf_pages.py` offline.
- `images/sandbox/third-party-licenses.json`, `THIRD_PARTY_LICENSES.md`: refreshed (pypdf 7.1.1,
  still BSD-3-Clause).
- `docs/guide/for-agents/working-in-a-sandbox.md`: one bullet on pypdf 7 and the renamed APIs.

## Breaking changes (pypdf 7.0.0 to 7.1.1) and what Kaiju changed

Sources: pypdf CHANGELOG, PRs #4306 (deprecation cleanup), #4292, #4304, #4401, #4412.

| Change                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Kaiju                                                                                                                                                                                                                                                    |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Python 3.9 dropped                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | None: the image runs Python 3.12.                                                                                                                                                                                                                        |
| `cryptography<43` dropped                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | None: cryptography is not in the image (pypdf uses its pure-Python fallback for RC4/AES).                                                                                                                                                                |
| Soft deprecations made hard (now raise `DeprecationError`): `PageObject.inline_images` (use `images`), `PdfWriter.add_js` (use `add_open_action`), `compress_identical_objects(remove_identicals=, remove_orphans=)` (use `remove_duplicates=`, `remove_unreferenced=`), `CatalogDictionary` (use `CatalogAttributes`), abbreviated inline-image filter names, `XmpInformation.write_to_stream` (use `PdfWriter.xmp_metadata`), `replace_contents()` on a page not attached to a writer, `Configuration` legacy fields | Kaiju code uses none (grep of repo: only the pdf skill's `pdf_text.py` and `pdf_pages.py` import pypdf, using `PdfReader`, `is_encrypted`, `pages`, `extract_text`, `metadata`, `PdfWriter.add_page/write`). Agents' own code could: guide bullet added. |
| Old hard deprecations removed: `decode_permissions`, `with_as_usage`, `CCITParameters`, `encryption_key` parameter of `write_to_stream`, `surfix`                                                                                                                                                                                                                                                                                                                                                                      | Already errors in 6.x; nothing to change.                                                                                                                                                                                                                |
| 7.0.0: file identifiers non-deterministic                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Kaiju does not compare written PDFs byte for byte; none.                                                                                                                                                                                                 |
| 7.1.0: positional args to `add_outline_item()` and boolean `remove_images()` deprecated (warn until 8.0)                                                                                                                                                                                                                                                                                                                                                                                                               | Not used by Kaiju; guide says to pass `add_outline_item()` arguments by keyword.                                                                                                                                                                         |

Security fixes in 7.0.0/7.0.1/7.1.1 (image size limits, xref stream and object stream limits) come
with the bump.

## Verification

- Image built on the remote amd64 Docker host as `kaiju-sandbox:g175`;
  `images/sandbox/test-image.sh kaiju-sandbox:g175`: passes (86 ok, no failures), including the new
  pypdf check and the offline skill-script check. Test image removed afterwards.
- `pnpm license:check`: passes (762 packages, 3 documented exceptions). `@kaiju/guide` tests: 33 passed. Prettier clean.

## Doc evaluation

The guide lists pypdf among the sandbox packages (`for-agents/working-in-a-sandbox.md`,
`files/notebooks.md`). Agents' code that used names deprecated in pypdf 6 now fails, so the agent
page gets a short bullet naming the replacements. `files/notebooks.md` only lists package names; no
change. The pdf skill's scripts need no change.
