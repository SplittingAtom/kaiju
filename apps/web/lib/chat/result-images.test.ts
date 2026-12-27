import { describe, expect, it } from "vitest";
import { parseEntry, resultImages } from "./entries";
import type { ThreadEntry } from "./types";

const PNG = "iVBORw0KGgo=";

describe("images of a tool result (KOBE-1123: a resource read's thumbnail)", () => {
  it("keeps raster images of the types models accept, as base64", () => {
    expect(
      resultImages([
        { type: "text", text: "x" },
        { type: "image", mimeType: "image/png", data: PNG },
        { type: "image", mimeType: "image/svg+xml", data: PNG },
        { type: "image", mimeType: "image/jpeg", data: "not base64!" },
        { type: "image", mimeType: "image/webp" },
      ]),
    ).toEqual([{ mimeType: "image/png", data: PNG }]);
    expect(resultImages("text")).toEqual([]);
  });

  it("keeps at most four, and none too large for a thumbnail", () => {
    const many = Array.from({ length: 6 }, () => ({
      type: "image",
      mimeType: "image/gif",
      data: PNG,
    }));
    expect(resultImages(many)).toHaveLength(4);
    const big = [{ type: "image", mimeType: "image/png", data: "A".repeat(200_000) }];
    expect(resultImages(big)).toEqual([]);
  });

  it("a parsed tool result carries them", () => {
    const entry: ThreadEntry = {
      entryId: "r1",
      parentId: "a1",
      seq: 2,
      type: "message",
      payload: {
        type: "message",
        message: {
          role: "toolResult",
          toolCallId: "tc1",
          toolName: "read_mcp_resource",
          content: [{ type: "image", mimeType: "image/png", data: PNG }],
          isError: false,
        },
      },
      payloadOffloaded: false,
      createdAt: "2026-12-26T10:00:00.000Z",
    };
    expect(parseEntry(entry)).toEqual({
      kind: "toolResult",
      toolCallId: "tc1",
      toolName: "read_mcp_resource",
      text: "[image]",
      isError: false,
      images: [{ mimeType: "image/png", data: PNG }],
    });
  });
});
