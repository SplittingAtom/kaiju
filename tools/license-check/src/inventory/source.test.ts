import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { renderInventory, renderNotice } from "./render.js";
import { handNotices, malformedRows, parseInventory, pendingRows } from "./source.js";

const BASE = `
notice: Kaiju
npm:
  title: npm
  intro: i
  exceptions: e.json
  deployables: { apps/web: web }
  platformPackages: []
imageReports: []
chartValues:
  global: first-party
  s3: site-provided
  bifrost: [bifrost]
`;

const section = (row: string) => `${BASE}
sections:
  - id: chart
    title: Chart
    intro: i
    rows:
      - id: bifrost
        component: Bifrost
        version: v2.2.5
        use: separate process
        where: cluster
        link: https://example.org/LICENSE
        images: [maximhq/bifrost]
${row}`;

describe("parseInventory", () => {
  it("parses the committed inventory", () => {
    const text = readFileSync(new URL("../../inventory.yaml", import.meta.url), "utf8");
    const inventory = parseInventory(text);
    expect(inventory.sections.map((s) => s.id)).toEqual([
      "images",
      "chart",
      "dev",
      "assets",
      "fonts",
      "vendored",
    ]);
    // KOBE-556, KOBE-1116: the vendored assistant-ui element and tool-ui Approval Card, MIT.
    expect(
      inventory.sections.find((s) => s.id === "vendored")?.rows.map((r) => [r.id, r.license]),
    ).toEqual([
      ["assistant-ui-reasoning-effort", "MIT"],
      ["assistant-ui-tool-ui-approval-card", "MIT"],
    ]);
    expect(inventory.sections.flatMap((s) => s.rows.map((r) => r.id))).toEqual(
      expect.arrayContaining(["pi", "agent-sandbox", "gvisor", "kata", "cnpg", "postgres"]),
    );
    // KOBE-555: the shipped faces, each with Chris's approval of 2026-11-07.
    const fonts = inventory.sections.find((s) => s.id === "fonts")?.rows ?? [];
    expect(fonts.map((r) => [r.id, r.license, r.approval])).toEqual(
      ["outfit", "jetbrains-mono"].map((id) => [
        id,
        "OFL-1.1",
        { by: "Chris", on: "2026-11-07", ref: "KOBE-555" },
      ]),
    );
  });

  it("accepts an allowed license without an approval", () => {
    const inventory = parseInventory(section("        license: Apache-2.0"));
    expect(malformedRows(inventory)).toEqual([]);
    expect(pendingRows(inventory)).toEqual([]);
  });

  it("lists a row marked pending gate review for the gate, without failing", () => {
    const inventory = parseInventory(
      section(
        "        license: GPL-2.0-only\n        reason: separate\n        pending: gate review",
      ),
    );
    expect(malformedRows(inventory)).toEqual([]);
    expect(pendingRows(inventory)).toEqual(["Bifrost v2.2.5 (GPL-2.0-only): separate"]);
  });

  it("rejects pending with any other value or next to an approval", () => {
    expect(() =>
      parseInventory(section("        license: GPL-2.0-only\n        pending: ask Chris")),
    ).toThrow(/pending: must be "gate review"/);
    expect(() =>
      parseInventory(
        section(
          "        license: GPL-2.0-only\n        pending: gate review\n" +
            "        approval: { by: Chris, on: 2026-10-17 }",
        ),
      ),
    ).toThrow(/only on a row without an approval/);
  });

  it("requires a reason and an approval or pending outside the allowed family", () => {
    const pending = parseInventory(
      section("        license: GPL-2.0-only\n        reason: separate"),
    );
    expect(malformedRows(pending)).toEqual([
      expect.stringContaining("chart/bifrost: GPL-2.0-only is outside the allowed family"),
    ]);
    const approved = parseInventory(
      section(
        "        license: GPL-2.0-only\n        reason: separate\n" +
          "        approval: { by: Chris, on: 2026-10-17, ref: KOBE-375 }",
      ),
    );
    expect(malformedRows(approved)).toEqual([]);
    expect(pendingRows(approved)).toEqual([]);
  });

  // KOBE-858: a component with no NOTICE file of its own (uriparser, statically linked in pyarrow)
  // carries its license text from its row into NOTICE.
  it("collects a row's notice text for NOTICE, and rejects an empty one", () => {
    const inventory = parseInventory(
      section("        license: BSD-3-Clause\n        notice: |\n          Copyright X\n"),
    );
    expect(handNotices(inventory)).toEqual([
      { component: "Bifrost", version: "v2.2.5", where: "cluster", text: "Copyright X" },
    ]);
    expect(handNotices(parseInventory(section("        license: MIT")))).toEqual([]);
    expect(() => parseInventory(section("        license: MIT\n        notice: ''"))).toThrow(
      /rows\[0\].notice: must be a non-empty string/,
    );
  });

  it("carries uriparser's BSD-3-Clause notice from the committed inventory", () => {
    const text = readFileSync(new URL("../../inventory.yaml", import.meta.url), "utf8");
    const uriparser = handNotices(parseInventory(text)).find((n) =>
      n.component.startsWith("uriparser "),
    );
    expect(uriparser?.where).toBe("sandbox image");
    expect(uriparser?.text).toMatch(/^uriparser - RFC 3986 URI parsing library\n/);
    expect(uriparser?.text).toContain("Redistributions  in binary  form  must  reproduce");
  });

  it("rejects a malformed approval date, an unknown row id and a missing field", () => {
    expect(() =>
      parseInventory(
        section("        license: MIT\n        approval: { by: Chris, on: 17.10.2026 }"),
      ),
    ).toThrow(/approval.on: must be YYYY-MM-DD/);
    expect(() =>
      parseInventory(section("        license: MIT").replace("[bifrost]", "[nope]")),
    ).toThrow(/chartValues.bifrost/);
    expect(() => parseInventory(section(""))).toThrow(/rows\[0\].license/);
  });
});

describe("render", () => {
  it("escapes table cells and lists hand rows with their notes", () => {
    const inventory = parseInventory(
      section(
        "        license: GPL-2.0-only\n        reason: a | b\n" +
          "        approval: { by: Chris, on: 2026-10-17, ref: KOBE-375 }",
      ),
    );
    const md = renderInventory({
      generated: [
        {
          title: "npm",
          intro: "i",
          rows: [
            {
              component: "x",
              version: "1",
              license: "MIT",
              use: "dev-only",
              where: "w",
              link: "https://l",
            },
          ],
        },
      ],
      sections: inventory.sections,
      appended: {},
      pending: ["x 1 (GPL-2.0-only): why"],
    });
    expect(md).toContain("## Pending gate review\n\nOutside the allowed family");
    expect(md).toContain("- x 1 (GPL-2.0-only): why\n");
    expect(md).toContain("| x | 1 | MIT | dev-only | w | [license](https://l) |");
    expect(md).toContain("1 packages, 0 of them shipped in an image.");
    expect(md).toContain("a \\| b Approved by Chris on 2026-10-17 (KOBE-375). |");
  });

  it("puts each bundled NOTICE after Kaiju's own", () => {
    const notice = renderNotice("Kaiju\nCopyright", [
      { component: "pyarrow", version: "25", where: "sandbox image", text: "Apache Arrow\n" },
    ]);
    expect(notice.startsWith("Kaiju\nCopyright\n")).toBe(true);
    expect(notice).toMatch(/pyarrow 25 \(sandbox image\)\n-+\n\nApache Arrow\n$/);
  });
});
