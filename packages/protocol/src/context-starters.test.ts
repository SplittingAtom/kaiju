import { describe, expect, it } from "vitest";
import {
  CONTEXT_STARTER_ARTIFACTS_MAX,
  CONTEXT_STARTER_OBJECT_REF_MAX,
  CONTEXT_STARTERS_MAX,
  CONTEXT_STARTERS_REPLY_SCHEMA,
  contextStarterHideBodySchema,
  contextStarterMemberSchema,
  contextStartersReplySchema,
  contextStartersRequestSchema,
  contextStartersResponseSchema,
  contextStartersWorkspaceBodySchema,
  contextStartersWorkspaceSchema,
} from "./context-starters.js";

const FILE_ID = "5f0c6c8e-1d2b-4c3a-9e8f-0a1b2c3d4e5f";
const CONNECTOR_ID = "6a1d7d9f-2e3c-4d4b-8f90-1b2c3d4e5f60";

const upload = { kind: "upload", fileId: FILE_ID } as const;
const table = {
  kind: "object",
  connectorId: CONNECTOR_ID,
  objectKind: "table",
  ref: "sales.orders_2026",
} as const;

describe("contextStartersRequestSchema (KOBE-1001, spec smart-starters 7.3)", () => {
  it("takes every artifact kind and both stages", () => {
    for (const stage of ["template", "model"] as const) {
      const ok = contextStartersRequestSchema.safeParse({
        agentId: null,
        artifacts: [upload, { kind: "workspace_file", path: "data/q3.csv" }, table],
        stage,
      });
      expect(ok.success).toBe(true);
    }
  });

  it("takes an object with its display name and the picker's describe and sample calls", () => {
    const ok = contextStartersRequestSchema.safeParse({
      agentId: FILE_ID,
      artifacts: [
        {
          ...table,
          name: "orders_2026",
          describe: { tool: "describe_table", arguments: { table: "sales.orders_2026" } },
          sample: { tool: "sample_rows", arguments: { table: "sales.orders_2026", limit: 20 } },
        },
      ],
      stage: "model",
    });
    expect(ok.success).toBe(true);
  });

  it("refuses unknown fields, empty or too many artifacts and long refs", () => {
    const base = { agentId: null, artifacts: [upload], stage: "template" };
    expect(contextStartersRequestSchema.safeParse({ ...base, extra: 1 }).success).toBe(false);
    expect(contextStartersRequestSchema.safeParse({ ...base, artifacts: [] }).success).toBe(false);
    const many = Array.from({ length: CONTEXT_STARTER_ARTIFACTS_MAX + 1 }, () => upload);
    expect(contextStartersRequestSchema.safeParse({ ...base, artifacts: many }).success).toBe(
      false,
    );
    const long = { ...table, ref: "x".repeat(CONTEXT_STARTER_OBJECT_REF_MAX + 1) };
    expect(contextStartersRequestSchema.safeParse({ ...base, artifacts: [long] }).success).toBe(
      false,
    );
    expect(
      contextStartersRequestSchema.safeParse({ ...base, artifacts: [{ ...upload, x: 1 }] }).success,
    ).toBe(false);
    expect(contextStartersRequestSchema.safeParse({ ...base, stage: "both" }).success).toBe(false);
    expect(
      contextStartersRequestSchema.safeParse({
        ...base,
        artifacts: [{ ...table, objectKind: "schema" }],
      }).success,
    ).toBe(false);
  });

  it("refuses control characters in a ref, a name or a tool name", () => {
    const base = { agentId: null, stage: "template" };
    for (const artifact of [
      { ...table, ref: "a\u0000b" },
      { ...table, name: "a\nb" },
      { ...table, describe: { tool: "bad tool", arguments: {} } },
    ]) {
      expect(
        contextStartersRequestSchema.safeParse({ ...base, artifacts: [artifact] }).success,
      ).toBe(false);
    }
  });
});

describe("contextStartersResponseSchema", () => {
  it("holds at most four chips within their bounds and a source", () => {
    const chip = { label: "Chart revenue by month", prompt: "Chart revenue by month." };
    expect(
      contextStartersResponseSchema.safeParse({ chips: [chip], source: "model" }).success,
    ).toBe(true);
    expect(contextStartersResponseSchema.safeParse({ chips: [], source: "template" }).success).toBe(
      true,
    );
    const five = Array.from({ length: CONTEXT_STARTERS_MAX + 1 }, () => chip);
    expect(contextStartersResponseSchema.safeParse({ chips: five, source: "cache" }).success).toBe(
      false,
    );
    expect(
      contextStartersResponseSchema.safeParse({
        chips: [{ label: "x".repeat(81), prompt: "p" }],
        source: "model",
      }).success,
    ).toBe(false);
    expect(contextStartersResponseSchema.safeParse({ chips: [], source: "other" }).success).toBe(
      false,
    );
  });
});

describe("contextStartersReplySchema (the model's reply)", () => {
  it("is 1..4 label and prompt pairs and matches the JSON schema's shape", () => {
    const one = { chips: [{ label: "a", prompt: "b" }] };
    expect(contextStartersReplySchema.safeParse(one).success).toBe(true);
    expect(contextStartersReplySchema.safeParse({ chips: [] }).success).toBe(false);
    expect(CONTEXT_STARTERS_REPLY_SCHEMA).toMatchObject({
      type: "object",
      required: ["chips"],
      additionalProperties: false,
    });
  });
});

describe("settings bodies", () => {
  it("are strict booleans", () => {
    expect(contextStartersWorkspaceBodySchema.safeParse({ enabled: true }).success).toBe(true);
    expect(contextStartersWorkspaceBodySchema.safeParse({ enabled: "yes" }).success).toBe(false);
    expect(contextStarterHideBodySchema.safeParse({ hidden: false }).success).toBe(true);
    expect(contextStarterHideBodySchema.safeParse({ hidden: false, x: 1 }).success).toBe(false);
    expect(
      contextStartersWorkspaceSchema.safeParse({ enabled: true, site_allowed: true, active: true })
        .success,
    ).toBe(true);
    expect(contextStarterMemberSchema.safeParse({ hidden: true, active: false }).success).toBe(
      true,
    );
  });
});
