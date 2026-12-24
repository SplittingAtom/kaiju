// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { isNoteTab, noteIdOfTab, noteTabId, onOpenNoteRequest, requestOpenNote } from "./note-tabs";

/** KOBE-1053 (MN-1): a memory note's tab in the artifact column, `note:<docId>`. */
const DOC = "0c0ffee0-0000-4000-8000-00000000000a";

describe("note tabs", () => {
  let off: (() => void) | undefined;
  afterEach(() => off?.());

  it("round-trips a doc id and refuses anything else", () => {
    expect(noteTabId(DOC.toUpperCase())).toBe(`note:${DOC}`);
    expect(noteIdOfTab(`note:${DOC}`)).toBe(DOC);
    expect(isNoteTab(`note:${DOC}`)).toBe(true);
    expect(noteIdOfTab(DOC)).toBeNull();
    expect(noteIdOfTab("note:MEMORY.md")).toBeNull();
    expect(noteIdOfTab(`file:note:${DOC}`)).toBeNull();
    expect(isNoteTab(`skill:${DOC}`)).toBe(false);
  });

  it("delivers valid open requests only", () => {
    const open = vi.fn();
    off = onOpenNoteRequest(open);
    requestOpenNote(DOC.toUpperCase());
    requestOpenNote("not-a-uuid");
    window.dispatchEvent(new CustomEvent("kaiju:open-note", { detail: null }));
    expect(open.mock.calls).toEqual([[DOC]]);
  });
});
