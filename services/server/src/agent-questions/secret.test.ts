import { describe, expect, it } from "vitest";
import { askUserInputSchema } from "@kaiju/protocol";
import { looksSecretQuestion } from "./secret.js";

const one = (q: Record<string, unknown>, title?: string) =>
  askUserInputSchema.parse({
    ...(title === undefined ? {} : { title }),
    questions: [{ id: "q", prompt: "Which region?", kind: "text", ...q }],
  });

describe("looksSecretQuestion (AU-9)", () => {
  it("refuses a question for a password, token or key in any text it shows", () => {
    expect(looksSecretQuestion(one({ prompt: "What is your password?" }))).toBe(true);
    expect(looksSecretQuestion(one({ hint: "Paste your API key here" }))).toBe(true);
    expect(looksSecretQuestion(one({ placeholder: "access token" }))).toBe(true);
    expect(looksSecretQuestion(one({}, "Enter the client secret"))).toBe(true);
    expect(
      looksSecretQuestion(
        one({
          kind: "single",
          options: [
            { value: "a", label: "A", description: "uses your private key" },
            { value: "b", label: "B" },
          ],
        }),
      ),
    ).toBe(true);
  });

  it("lets an ordinary question through", () => {
    expect(looksSecretQuestion(one({}))).toBe(false);
    expect(looksSecretQuestion(one({ prompt: "Overwrite or keep both?" }))).toBe(false);
  });
});
