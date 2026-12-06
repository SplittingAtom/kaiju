import { describe, expect, it } from "vitest";
import { maskSecrets } from "./stderr-mask.js";

/** KOBE-911 review: Pi's stderr tail is logged; token-like text in it is masked first. */
describe("maskSecrets", () => {
  it("masks bearer tokens, JWTs, prefixed keys and key=value secrets", () => {
    const out = maskSecrets(
      [
        "Authorization: Bearer abc.def-123456789",
        "token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl",
        "using sk-proj-ABCDEFGH12345678 and ghp_ABCDEFGHIJKLMNOP1234",
        'apiKey: "s3cr3t-value" password=hunter2 token=xyz789',
      ].join("\n"),
    );
    for (const secret of [
      "abc.def-123456789",
      "eyJhbGciOiJIUzI1NiJ9",
      "sk-proj-ABCDEFGH12345678",
      "ghp_ABCDEFGHIJKLMNOP1234",
      "s3cr3t-value",
      "hunter2",
      "xyz789",
    ]) {
      expect(out).not.toContain(secret);
    }
  });

  it("keeps ordinary error text", () => {
    const text =
      "Error: ENOENT: no such file or directory, open '/tmp/x'\n    at main (cli.js:12:3)";
    expect(maskSecrets(text)).toBe(text);
  });
});
