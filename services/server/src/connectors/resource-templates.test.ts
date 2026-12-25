import { describe, expect, it } from "vitest";
import {
  applyTemplateDrift,
  liveTemplates,
  type LiveTemplates,
  type StoredTemplate,
} from "./resource-templates.js";

function must<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("missing");
  return value;
}

const tpl = (uriTemplate: string, description = "d") => ({
  uriTemplate,
  name: uriTemplate.split("/").pop() ?? "x",
  description,
});
const live = (...entries: unknown[]): LiveTemplates => liveTemplates(entries, 0, false, 200);

function stored(
  l: LiveTemplates,
  i: number,
  state: StoredTemplate["state"],
  extra: Partial<StoredTemplate> = {},
): StoredTemplate {
  const t = must(l.templates[i]);
  return {
    id: `id-${i}`,
    uriTemplate: t.definition.uriTemplate,
    pinnedHash: t.hash,
    state,
    approvedAt: state === "approved" ? new Date() : null,
    proposed: null,
    ...extra,
  };
}

describe("liveTemplates (KOBE-1119, CR-2)", () => {
  it("pins checked entries, refuses ui:// and duplicates, cuts at the cap", () => {
    const l = liveTemplates(
      [tpl("db://t/{a}"), tpl("db://t/{a}"), tpl("ui://app/{x}"), { nope: 1 }, tpl("db://t/{b}")],
      2,
      false,
      1,
    );
    expect(l.templates.map((t) => t.definition.uriTemplate)).toEqual(["db://t/{a}"]);
    expect(l.invalid).toBe(5);
    expect(l.truncated).toBe(true);
  });
});

describe("applyTemplateDrift", () => {
  const v1 = live(tpl("db://t/{a}"));
  const v2 = live(tpl("db://t/{a}", "changed"));

  it("a new template waits", () => {
    const d = applyTemplateDrift([], v1);
    expect(d.writes).toEqual([{ kind: "insert", live: v1.templates[0] }]);
    expect(d.added).toBe(1);
  });

  it("a changed approved template is disabled with the live one proposed", () => {
    const d = applyTemplateDrift([stored(v1, 0, "approved")], v2);
    expect(d.writes[0]).toMatchObject({
      kind: "update",
      state: "disabled",
      proposed: { hash: must(v2.templates[0]).hash },
    });
    expect(d.changed).toBe(1);
  });

  it("a drifted template that goes back to its approval is approved again, no event", () => {
    const row = stored(v1, 0, "disabled", {
      approvedAt: new Date(),
      proposed: { definition: must(v2.templates[0]).definition, hash: must(v2.templates[0]).hash },
    });
    const d = applyTemplateDrift([row], v1);
    expect(d.writes[0]).toMatchObject({ kind: "update", state: "approved", proposed: null });
    expect(d.changed).toBe(0);
  });

  it("a template a Site admin disabled stays off when listed unchanged", () => {
    const d = applyTemplateDrift([stored(v1, 0, "disabled")], v1);
    expect(d.writes).toEqual([{ kind: "seen", id: "id-0" }]);
  });

  it("a pending template takes the changed definition", () => {
    const d = applyTemplateDrift([stored(v1, 0, "pending")], v2);
    expect(d.writes[0]).toMatchObject({ kind: "update", state: "pending", proposed: null });
  });

  it("removes what a full listing lacks, keeps it when the listing was cut", () => {
    const row = stored(v1, 0, "approved");
    expect(applyTemplateDrift([row], live()).removed).toBe(1);
    const cut = liveTemplates([], 0, true, 200);
    expect(applyTemplateDrift([row], cut).writes).toEqual([]);
  });
});
