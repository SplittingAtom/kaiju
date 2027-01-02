import { describe, expect, it } from "vitest";
import { visible } from "./visible";

const at = (code: number) => String.fromCodePoint(code);

describe("visible", () => {
  it("escapes controls, bidi and zero-width characters, and keeps line breaks", () => {
    expect(visible("a\u202eb\u200bc\td\ne")).toBe("a\\u202eb\\u200bc\\u0009d\ne");
    expect(visible("a\nb\tc", /\t/)).toBe("a\\u000ab\tc");
  });

  it.each([
    0x034f, 0x115f, 0x1160, 0x1680, 0x17b4, 0x17b5, 0x180b, 0x180f, 0x2800, 0x3164, 0xfe00, 0xfe0e,
    0xfe0f, 0xffa0,
  ])("escapes U+%s, which shows as nothing or as a blank (KOBE-1211)", (code) => {
    const escaped = `\\u${code.toString(16).padStart(4, "0")}`;
    expect(visible(`plan${at(code)}.md`)).toBe(`plan${escaped}.md`);
  });

  it("escapes characters past U+FFFF with braces, so the next letter isn't read as a digit", () => {
    expect(visible(`a${at(0xe0100)}b${at(0xe01ef)}`)).toBe("a\\u{e0100}b\\u{e01ef}");
    expect(visible(`a${at(0xe0041)}`)).toBe("a\\u{e0041}");
    expect(visible(`a${at(0xe0fff)}`)).toBe("a\\u{e0fff}");
  });

  it.each(["❤️", "👩‍💻", "👩🏽‍💻", "🏳️‍🌈", "👨‍👩‍👧", "❤️‍🔥", "1️⃣", "#️⃣", "🇧🇪", "👍🏽"])(
    "keeps the emoji %s",
    (emoji) => {
      expect(visible(`ok ${emoji} done`)).toBe(`ok ${emoji} done`);
    },
  );

  it("escapes what hides behind an emoji or between other characters", () => {
    expect(visible("😀\ufe0f\ufe0f")).toBe("😀\ufe0f\\ufe0f");
    expect(visible("😀\ufe01")).toBe("😀\\ufe01");
    expect(visible("😀\u200d")).toBe("😀\\u200d");
    expect(visible("😀\u200d\u200d😀")).toBe("😀\\u200d\\u200d😀");
    expect(visible("a\u200d😀")).toBe("a\\u200d😀");
    expect(visible("1\ufe0f2")).toBe("1\\ufe0f2");
    expect(visible(`😀${at(0xe0100)}`)).toBe("😀\\u{e0100}");
  });

  it.each([
    ["Persian", "مشاهده\u200cها"],
    ["Persian with a vowel sign", "خانه\u0650\u200cمن"],
    ["Hindi", "क्\u200dष"],
    ["Bengali", "র\u200d্য"],
    ["Malayalam", "ന്\u200dറ"],
    ["Sinhala", "ශ්\u200dරී"],
  ])("keeps the one joiner inside a word of %s", (_what, word) => {
    expect(visible(word)).toBe(word);
  });

  it("escapes a joiner elsewhere: doubled, at an end, in Latin or between two scripts", () => {
    expect(visible("ه\u200c\u200cها")).toBe("ه\\u200c\\u200cها");
    expect(visible("ها\u200c")).toBe("ها\\u200c");
    expect(visible("\u200cها")).toBe("\\u200cها");
    expect(visible("ه\u200c ها")).toBe("ه\\u200c ها");
    expect(visible("pay\u200cpal")).toBe("pay\\u200cpal");
    expect(visible("한\u200d국")).toBe("한\\u200d국");
    expect(visible("ه\u200cक")).toBe("ه\\u200cक");
    // Marks alone are no word: a letter of the script has to stand on each side.
    expect(visible("pay\u0650\u200c\u0650pal")).toBe("pay\u0650\\u200c\u0650pal");
    expect(visible("ه\u200c\u0650pal")).toBe("ه\\u200c\u0650pal");
    expect(visible("pay\u0650\u200cه")).toBe("pay\u0650\\u200cه");
    expect(visible("१\u200c२")).toBe("१\\u200c२");
  });

  it("leaves ordinary text of other scripts as it is", () => {
    for (const text of ["café", "한국어", "日本語", "ភាសាខ្មែរ", "हिन्दी", "العربية"]) {
      expect(visible(text)).toBe(text);
    }
  });
});
