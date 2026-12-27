import { describe, expect, it } from "vitest";
import {
  DEFERRED_TOOLS_THRESHOLD,
  parseConnectorToolExposure,
  runToolExposure,
} from "./connector-tool-exposure.js";

describe("connector tool exposure (KOBE-1067)", () => {
  it("defers automatically only above 15 tools", () => {
    expect(DEFERRED_TOOLS_THRESHOLD).toBe(15);
    expect(runToolExposure("auto", 15)).toBe("direct");
    expect(runToolExposure("auto", 16)).toBe("deferred");
    expect(runToolExposure("auto", 0)).toBe("direct");
  });

  it("keeps a Site admin's choice whatever the count", () => {
    expect(runToolExposure("direct", 200)).toBe("direct");
    expect(runToolExposure("deferred", 1)).toBe("deferred");
  });

  it("reads anything unknown as auto", () => {
    expect(parseConnectorToolExposure("deferred")).toBe("deferred");
    expect(parseConnectorToolExposure("codemode")).toBe("auto");
    expect(parseConnectorToolExposure(null)).toBe("auto");
  });
});
