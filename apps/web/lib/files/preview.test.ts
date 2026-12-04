import { describe, expect, it } from "vitest";
import { isTextPreview } from "./editor";
import {
  decodePreviewText,
  defaultModeOf,
  hasVersionTabs,
  proposalFrameUrl,
  fileTabId,
  filePathOfTab,
  cutTextMessage,
  imageDataUrl,
  previewLimit,
  previewOf,
  tooLargeMessage,
  tabDomId,
  workspaceFrameUrl,
} from "./preview";

describe("file tab ids", () => {
  it("round-trip a path and never look like an artifact id", () => {
    const id = fileTabId("notes/todo list.md");
    expect(id).toBe("file:notes/todo list.md");
    expect(filePathOfTab(id)).toBe("notes/todo list.md");
    expect(filePathOfTab("00000000-0000-4000-8000-000000000001")).toBeNull();
    expect(filePathOfTab("file:")).toBeNull();
    expect(filePathOfTab("file:/etc/passwd")).toBeNull();
    expect(filePathOfTab("file:a/../b")).toBeNull();
    expect(filePathOfTab(`file:${"a".repeat(1025)}`)).toBeNull();
  });

  it("make DOM ids without whitespace that keep distinct tabs distinct", () => {
    const a = tabDomId("file:a b/c_2f.md");
    expect(a).not.toMatch(/\s/);
    expect(a).not.toBe(tabDomId("file:a b/c/.md"));
    expect(tabDomId("00000000-0000-4000-8000-000000000001")).toBe(
      "00000000-0000-4000-8000-000000000001",
    );
  });
});

describe("previewOf", () => {
  it.each([
    ["README.md", "markdown"],
    ["a/b.MARKDOWN", "markdown"],
    ["data.csv", "csv"],
    ["data.tsv", "tsv"],
    ["x.json", "json"],
    ["main.py", "code"],
    ["app.TS", "code"],
    ["notes.txt", "text"],
    ["run.log", "text"],
    ["Dockerfile", "code"],
    ["pic.png", "image"],
    ["pic.JPEG", "image"],
    ["anim.gif", "image"],
    ["p.webp", "image"],
    ["logo.svg", "svg"],
    ["index.html", "html"],
    ["old.htm", "html"],
    ["doc.pdf", "pdf"],
    ["SCAN.PDF", "pdf"],
    ["archive.zip", "none"],
    ["noext", "none"],
  ])("%s is %s", (path, kind) => {
    expect(previewOf(path).kind).toBe(kind);
  });

  it("names the language of code and the image type", () => {
    expect(previewOf("main.py")).toEqual({ kind: "code", language: "python" });
    expect(previewOf("pic.jpg")).toEqual({ kind: "image", mime: "image/jpeg" });
    expect(previewOf("logo.svg")).toEqual({ kind: "svg", mime: "image/svg+xml" });
  });
});

describe("decodePreviewText", () => {
  const enc = (s: string) => new TextEncoder().encode(s);

  it("decodes UTF-8 and refuses binary", () => {
    expect(decodePreviewText(enc("héllo"), false)).toBe("héllo");
    expect(decodePreviewText(new Uint8Array([0x68, 0x00, 0x69]), false)).toBeNull();
    expect(decodePreviewText(new Uint8Array([0xff, 0xfe, 0x41]), false)).toBeNull();
  });

  it("drops a character cut in half by the cap", () => {
    const cut = enc("ab€").slice(0, 3); // "ab" + the first byte of "€"
    expect(decodePreviewText(cut, true)).toBe("ab");
    expect(decodePreviewText(cut, false)).toBeNull();
  });
});

describe("urls", () => {
  it("builds the frame url with the team in the query", () => {
    expect(workspaceFrameUrl("site/a b.html", "t-1")).toBe(
      "/v1/workspace/frame?path=site%2Fa+b.html&team=t-1",
    );
  });

  it("builds the proposal frame url, proposed by default or the base version (KOBE-873)", () => {
    const p = { id: "p-1", threadId: "th-1" };
    expect(proposalFrameUrl(p, "t-1")).toBe(
      "/v1/workspace/proposal-frame?proposal=p-1&thread=th-1&team=t-1",
    );
    expect(proposalFrameUrl(p, "t-1", "base")).toBe(
      "/v1/workspace/proposal-frame?proposal=p-1&thread=th-1&team=t-1&version=base",
    );
  });

  it("reviews HTML and Markdown proposals in version tabs, other files in Diffs alone (KOBE-874)", () => {
    for (const p of ["a.html", "b.HTM", "c.md"]) expect(hasVersionTabs(p), p).toBe(true);
    for (const p of ["a.txt", "a.py", "a.json", "a.csv", "a.svg"])
      expect(hasVersionTabs(p), p).toBe(false);
  });

  it("makes data urls for images (the page CSP allows data:, not blob:)", () => {
    expect(imageDataUrl(new Uint8Array([1, 2, 3]), "image/png")).toBe("data:image/png;base64,AQID");
  });
});

describe("large-file messages (KOBE-807)", () => {
  it("each kind has its limit, named in the message", () => {
    expect(previewLimit(previewOf("a.png"))).toEqual({ bytes: 10 * 1024 * 1024, what: "Images" });
    expect(previewLimit(previewOf("a.svg"))?.what).toBe("Images");
    expect(previewLimit(previewOf("a.html"))).toEqual({ bytes: 1024 * 1024, what: "HTML files" });
    expect(previewLimit(previewOf("a.pdf"))).toEqual({ bytes: 25 * 1024 * 1024, what: "PDFs" });
    expect(previewLimit(previewOf("a.md"))?.what).toBe("Text files");
    expect(previewLimit(previewOf("a.bin"))).toBeNull();
  });

  it("says the size and the limit the same way for every kind", () => {
    expect(tooLargeMessage(previewOf("p.png"), 12 * 1024 * 1024)).toBe(
      "This file is too large to preview (12 MB). Images over 10 MB are not previewed.",
    );
    expect(tooLargeMessage(previewOf("x.html"), null)).toBe(
      "This file is too large to preview. HTML files over 1 MB are not previewed.",
    );
    expect(cutTextMessage(1536 * 1024)).toBe(
      "Showing the first 1 MB of 1.5 MB. Text files over 1 MB open cut and read-only.",
    );
    expect(cutTextMessage(null)).toBe(
      "Showing the first 1 MB. Text files over 1 MB open cut and read-only.",
    );
  });
});

describe("the mode a file opens in (KOBE-802)", () => {
  it("Python opens Raw, every other kind Rendered", () => {
    expect(defaultModeOf("src/job.py")).toBe("raw");
    for (const p of ["a.md", "a.csv", "a.json", "a.ts", "a.sh", "a.txt", "a.html", "a.png"]) {
      expect(defaultModeOf(p)).toBe("rendered");
    }
  });

  it("PDFs and images have no text modes: the editor (and its Raw switch) never opens them", () => {
    for (const p of ["a.pdf", "a.png", "a.svg"]) {
      expect(defaultModeOf(p)).toBe("rendered");
      expect(isTextPreview(previewOf(p))).toBe(false);
    }
  });
});
