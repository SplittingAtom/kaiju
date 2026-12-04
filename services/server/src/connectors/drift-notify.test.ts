import { describe, expect, it } from "vitest";
import { driftMessage, templatesSkippedMessage } from "./drift-notify.js";

/** KOBE-884: the template limit is 3 MiB (MA9 as amended 2026-12-04). */
describe("template mail texts (KOBE-884)", () => {
  const URL = "https://kaiju.example";

  it("states the 3 MiB limit for an invalid template", () => {
    const mail = driftMessage(
      URL,
      {
        name: "catalyst",
        tools: [],
        invalid: [{ uri: "ui://c/app", reason: "ui_resource_invalid" }],
      },
      "a@b.test",
      "Kaiju",
    );
    expect(mail.text).toContain("up to 3 MiB");
    expect(mail.text).not.toContain("512 KiB");
  });

  it("explains a template part skipped for its total size", () => {
    const mail = templatesSkippedMessage(
      URL,
      { name: "catalyst", reason: "too_large" },
      "a@b.test",
      "Kaiju",
    );
    expect(mail.text).toContain("larger together than Kaiju reads in one check (12 MiB)");
  });
});
