import { describe, expect, it } from "vitest";
import {
  PROTOCOL_DISCOVER_MAX_BYTES,
  connectorProtocolOf,
  parseConnectorProtocol,
  protocolChanged,
  protocolColumns,
} from "./protocol.js";

describe("connector protocol (KOBE-1012)", () => {
  it("parses a modern era with its server/discover result and a legacy era without one", () => {
    expect(
      parseConnectorProtocol({ era: "modern", version: "2026-07-28", discover: { a: 1 } }),
    ).toEqual({ era: "modern", version: "2026-07-28", discover: { a: 1 } });
    expect(parseConnectorProtocol({ era: "legacy", version: "2025-11-25" })).toEqual({
      era: "legacy",
      version: "2025-11-25",
    });
  });

  it("refuses an unknown era, a malformed version or a legacy discover result", () => {
    expect(parseConnectorProtocol({ era: "future", version: "2026-07-28" })).toBeUndefined();
    expect(parseConnectorProtocol({ era: "legacy", version: "v2" })).toBeUndefined();
    expect(
      parseConnectorProtocol({ era: "legacy", version: "2025-11-25", discover: {} }),
    ).toBeUndefined();
    expect(parseConnectorProtocol(undefined)).toBeUndefined();
  });

  it("drops a discover result over the cap but keeps the era and version", () => {
    const big = { pad: "x".repeat(PROTOCOL_DISCOVER_MAX_BYTES) };
    expect(parseConnectorProtocol({ era: "modern", version: "2026-07-28", discover: big })).toEqual(
      { era: "modern", version: "2026-07-28" },
    );
  });

  it("maps to and from the connector's columns", () => {
    const modern = { era: "modern", version: "2026-07-28", discover: { x: true } } as const;
    expect(protocolColumns(modern)).toEqual({
      protocolEra: "modern",
      protocolVersion: "2026-07-28",
      protocolDiscover: { x: true },
    });
    expect(connectorProtocolOf(protocolColumns(modern))).toEqual(modern);
    expect(
      connectorProtocolOf({ protocolEra: null, protocolVersion: null, protocolDiscover: null }),
    ).toBeUndefined();
  });

  it("counts a change of era or version, never the discover result or a first record", () => {
    const legacy = { era: "legacy", version: "2025-11-25" } as const;
    expect(protocolChanged(undefined, legacy)).toBe(false);
    expect(protocolChanged(legacy, { era: "legacy", version: "2025-06-18" })).toBe(true);
    expect(protocolChanged(legacy, { era: "modern", version: "2026-07-28" })).toBe(true);
    expect(
      protocolChanged(
        { era: "modern", version: "2026-07-28", discover: { a: 1 } },
        { era: "modern", version: "2026-07-28", discover: { a: 2 } },
      ),
    ).toBe(false);
  });
});
