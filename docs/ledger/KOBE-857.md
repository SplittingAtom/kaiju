# KOBE-857: pypdf 6.21.4 -> 7.2.0 in the sandbox image (Dependabot #656)

Branch `group-175-kobe-857-pypdf7` (from main 9fd42972). Dependabot #656 proposed 7.1.1; review L4
moved the bump to 7.2.0 (2026-11-26) for its security fixes.

## Changes

- `images/sandbox/requirements.in`: `pypdf==7.2.0`.
- `images/sandbox/requirements.txt`: relocked with
  `uv pip compile requirements.in -o requirements.txt --generate-hashes --unsafe-package debugpy --python-version 3.12 --python-platform x86_64-manylinux_2_28 --no-header -P pypdf`
  (uv's trailing "excluded packages" comment removed, as the file never had it). Only the pypdf
  entry changed; it now carries the wheel and sdist hashes (both checked against PyPI).
  Dependabot's lock was not taken because it would add debugpy, which stays out of the image
  (KOBE-464). pypdf 7 has no new dependencies on Python 3.12.
- `images/sandbox/test-image.sh`: new check "pypdf 7: read, split, merge, metadata, write"
  (reportlab-made PDF; `PdfReader`, `extract_text`, `PdfWriter.add_page/append/add_metadata/write`,
  re-read; DeprecationWarnings as errors; asserts version 7). The skill-script check already runs
  `pdf_text.py` and `pdf_pages.py` offline.
- `images/sandbox/third-party-licenses.json`, `THIRD_PARTY_LICENSES.md`: refreshed (pypdf 7.2.0,
  still BSD-3-Clause).
- `docs/guide/for-agents/working-in-a-sandbox.md`: one short bullet on pypdf 7.

## Breaking changes (pypdf 7.0.0 to 7.2.0) and what Kaiju changed

Sources: pypdf CHANGELOG, PRs #4306 (deprecation cleanup), #4292, #4304, #4296, #4401, #4412,
#4472, #4508.

Kaiju's own pypdf use is only the pdf skill's `pdf_text.py` and `pdf_pages.py` (`PdfReader`,
`is_encrypted`, `pages`, `extract_text`, `metadata`, `PdfWriter.add_page/write`), which none of
the changes below touch. "Agents" in the table means agents' own code in the sandbox.

| Change                                                                                                                                                                                                                                                                                                                                                                                                                   | Kaiju                                                                                                                            |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| 7.0: Python 3.9 dropped                                                                                                                                                                                                                                                                                                                                                                                                  | None: the image runs Python 3.12.                                                                                                |
| 7.0: `cryptography<43` dropped                                                                                                                                                                                                                                                                                                                                                                                           | None: cryptography is not in the image. pypdf's fallback covers RC4 only; AES-encrypted PDFs need cryptography (same as on 6.x). |
| 7.0: soft deprecations now raise `DeprecationError`: `PageObject.inline_images` (getter and setter; use `images`), `add_js` (`add_open_action`), `remove_identicals`/`remove_orphans` (`remove_duplicates`/`remove_unreferenced`), `CatalogDictionary` (`CatalogAttributes`), `get_fields(stack=)`, `XmpInformation.write_to_stream` (`PdfWriter.xmp_metadata`), `replace_contents()` on a page not attached to a writer | Unused by Kaiju. Agents: guide bullet added.                                                                                     |
| 7.0: legacy module-level configuration constants (e.g. a changed `MERGE_CROP_BOX`) now raise instead of applying                                                                                                                                                                                                                                                                                                         | Unused by Kaiju.                                                                                                                 |
| 7.0: abbreviated filter names on non-inline streams (malformed PDFs) now raise; inline-image abbreviations are still expanded                                                                                                                                                                                                                                                                                            | Such PDFs now fail in `extract_text()` and `pdf_text.py` instead of reading with a warning. Accepted: the PDFs are non-standard. |
| 7.0: removed `decode_permissions`, `with_as_usage`, `CCITParameters`, `surfix`; the `encryption_key` parameter of every `write_to_stream` is gone (a TypeError even when passing `None`)                                                                                                                                                                                                                                 | Unused by Kaiju; the old names already raised in 6.x.                                                                            |
| 7.0: XMP packets serialized without an XML declaration (#4296)                                                                                                                                                                                                                                                                                                                                                           | None: Kaiju writes no XMP.                                                                                                       |
| 7.0: file identifiers non-deterministic                                                                                                                                                                                                                                                                                                                                                                                  | None: Kaiju does not compare written PDFs byte for byte.                                                                         |
| 7.1: positional args to `add_outline_item()` and boolean `remove_images()` deprecated (warn until 8.0)                                                                                                                                                                                                                                                                                                                   | Unused by Kaiju; the guide says to pass `add_outline_item()` arguments by keyword.                                               |
| 7.2: `parse_filename_page_ranges` and `ContentStream.write_to_stream(encryption_key)` deprecated                                                                                                                                                                                                                                                                                                                         | Unused by Kaiju.                                                                                                                 |

Security fixes come with the bump: 7.0.0, 7.0.1 and 7.1.1 (image size limits, xref stream and
object stream limits) and 7.2.0 (embedded-files memory limit, indexed colour-space lookup size,
cmap size validation).

## Verification

- Image built on the remote amd64 Docker host as `kaiju-sandbox:g175`;
  `images/sandbox/test-image.sh kaiju-sandbox:g175` passes on 7.1.1 (86 ok) and on 7.2.0 (86 ok),
  including the new pypdf check and the offline skill-script check. Test image removed afterwards.
- `pnpm license:check`: passes (762 packages, 3 documented exceptions). `@kaiju/guide` tests: 33
  passed. Prettier clean.

## Doc evaluation

The guide lists pypdf among the sandbox packages (`for-agents/working-in-a-sandbox.md`,
`files/notebooks.md`). Agents' code that used names deprecated in pypdf 6 now fails, so the agent
page gets a short bullet: such names raise `DeprecationError` naming the replacement, with two
examples, plus keyword arguments for `add_outline_item()`. `files/notebooks.md` only lists package
names, so it is unchanged. The pdf skill's scripts need no change.
