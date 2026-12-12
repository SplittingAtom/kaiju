import { describe, expect, it } from "vitest";
import { categoryOf, cleanName, isTextSample, shownName } from "./artifact-meta.js";
import { templateChips } from "./templates.js";

const file = (name: string) =>
  ({ kind: "file", name, category: categoryOf(name), sizeBytes: 10, mimeType: "" }) as const;
const table = (name: string, columns?: { name: string; type: string }[]) =>
  ({ kind: "table", name, connectorName: "lake", ...(columns ? { columns } : {}) }) as const;

describe("templateChips (KOBE-1001, spec 7.3 template rules)", () => {
  it("gives a table's chips from its columns", () => {
    const chips = templateChips([
      table("orders", [
        { name: "region", type: "varchar" },
        { name: "revenue", type: "numeric(12,2)" },
        { name: "day", type: "date" },
      ]),
    ]);
    expect(chips.map((c) => c.label)).toEqual([
      "Describe the columns of orders",
      "Chart revenue by day from orders",
      "Which region has the highest revenue in orders?",
      "Show the first 20 rows of orders",
    ]);
    expect(chips[1]?.prompt).toBe("Chart `revenue` by `day` from `orders`.");
  });

  it("gives a table without known columns the describe and first-rows chips", () => {
    expect(templateChips([table("orders")]).map((c) => c.label)).toEqual([
      "Describe the columns of orders",
      "Show the first 20 rows of orders",
    ]);
  });

  it("follows the file type", () => {
    const label = (n: string) => templateChips([file(n)])[0]?.label;
    expect(label("q3.csv")).toBe("Summarise q3.csv and flag odd values");
    expect(label("plan.pdf")).toBe("Summarise plan.pdf in five bullets");
    expect(label("chart.png")).toBe("Describe chart.png");
    expect(label("main.py")).toBe("Explain what main.py does");
    expect(label("blob.bin")).toBe("What is in blob.bin?");
  });

  it("puts a combined chip first for two of a kind, then each artifact in turn (CS-6)", () => {
    const chips = templateChips([file("q3.csv"), file("q4.csv")]);
    expect(chips[0]?.label).toBe("Compare q3.csv and q4.csv");
    expect(chips.slice(1).map((c) => c.label)).toEqual([
      "Summarise q3.csv and flag odd values",
      "Summarise q4.csv and flag odd values",
      "Chart the main trend in q3.csv",
    ]);
    expect(templateChips([table("a"), table("b")])[0]?.label).toBe(
      "Join a and b and summarise the result",
    );
    expect(templateChips([file("a.csv"), file("b.png")])[0]?.label).not.toMatch(/^Compare/);
  });

  it("keeps at most four chips", () => {
    expect(templateChips(["a", "b", "c", "d", "e"].map((n) => file(`${n}.py`)))).toHaveLength(4);
  });

  it("never lets a name break out of its code span or carry invisible characters", () => {
    const [chip] = templateChips([file("evil`$(rm -rf);‮.txt")]);
    expect(chip?.prompt).toBe("Summarise `evil(rm -rf).txt` in five bullets.");
    expect(cleanName("a​b\u0000c")).toBe("abc");
  });

  it("clips long names in labels to 40 characters", () => {
    expect(shownName("x".repeat(60))).toHaveLength(40);
    const [chip] = templateChips([file(`${"y".repeat(100)}.md`)]);
    expect(chip?.label.length).toBeLessThanOrEqual(80);
  });
});

describe("isTextSample", () => {
  it("samples text and code, never binaries, PDFs or images", () => {
    expect(isTextSample("a.csv", "")).toBe(true);
    expect(isTextSample("a.py", "")).toBe(true);
    expect(isTextSample("notes", "text/plain")).toBe(true);
    expect(isTextSample("a.pdf", "application/pdf")).toBe(false);
    expect(isTextSample("a.xlsx", "")).toBe(false);
    expect(isTextSample("a.png", "image/png")).toBe(false);
  });
});
