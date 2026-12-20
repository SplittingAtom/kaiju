import { describe, expect, it } from "vitest";
import { checkContent, looksSecret, parseElicitation } from "./form.js";
import { planElicitation, type PlanInput } from "./plan.js";
import { checkElicitationUrl } from "./url.js";

const form = (requestedSchema: unknown, message = "Which one?") => ({
  method: "elicitation/create",
  params: { mode: "form", message, requestedSchema },
});
const confirm = form({ type: "object", properties: {} }, "Delete the issue?");
const url = (link: string) => ({
  method: "elicitation/create",
  params: { mode: "url", message: "Sign the form", url: link },
});

const base: PlanInput = {
  request: confirm,
  connector: { url: "https://mcp.example.com/mcp", linkOrigins: [] },
  unattended: false,
  allowRule: undefined,
  timeoutMs: 600_000,
  maxWaitMs: 1_800_000,
};

describe("parseElicitation (KOBE-986)", () => {
  it("turns a flat schema into card fields", () => {
    const parsed = parseElicitation(
      form({
        type: "object",
        properties: {
          name: { type: "string", title: "Name", minLength: 1, maxLength: 50 },
          email: { type: "string", format: "email" },
          size: { type: "integer", minimum: 1, maximum: 10, default: 3 },
          urgent: { type: "boolean", default: false },
          colour: { type: "string", enum: ["r", "g"], enumNames: ["Red", "Green"] },
          tier: { type: "string", oneOf: [{ const: "a", title: "Tier A" }] },
          tags: { type: "array", items: { type: "string", enum: ["x", "y"] }, maxItems: 2 },
        },
        required: ["name", "size"],
      }),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok || parsed.mode !== "form") return;
    expect(parsed.fields.map((f) => [f.name, f.kind, f.required])).toEqual([
      ["name", "text", true],
      ["email", "text", false],
      ["size", "integer", true],
      ["urgent", "boolean", false],
      ["colour", "select", false],
      ["tier", "select", false],
      ["tags", "multiselect", false],
    ]);
    expect(parsed.fields[4]?.options).toEqual([
      { value: "r", label: "Red" },
      { value: "g", label: "Green" },
    ]);
    expect(parsed.fields[2]?.default).toBe(3);
  });

  it("refuses nested objects, unknown methods and non-object schemas", () => {
    expect(
      parseElicitation(form({ type: "object", properties: { a: { type: "object" } } })),
    ).toEqual({ ok: false, reason: "unsupported_request" });
    expect(parseElicitation({ method: "sampling/createMessage", params: {} }).ok).toBe(false);
    expect(parseElicitation(form({ type: "string" })).ok).toBe(false);
    expect(parseElicitation(undefined).ok).toBe(false);
  });

  it("refuses forms with secret-looking fields (EL-3)", () => {
    for (const [name, schema] of [
      ["password", { type: "string" }],
      ["apiKey", { type: "string" }],
      ["api_key", { type: "string" }],
      ["github_token", { type: "string" }],
      ["client-secret", { type: "string" }],
      ["value", { type: "string", format: "password" }],
      ["value", { type: "string", title: "Your API key" }],
    ] as const) {
      expect(
        parseElicitation(form({ type: "object", properties: { [name]: schema } })),
        name,
      ).toEqual({ ok: false, reason: "secret_fields" });
    }
    expect(looksSecret("max_tokens", { type: "integer" })).toBe(false);
    expect(looksSecret("keyword", { type: "string" })).toBe(false);
  });
});

describe("checkContent (KOBE-986)", () => {
  const parsed = parseElicitation(
    form({
      type: "object",
      properties: {
        name: { type: "string", maxLength: 5 },
        size: { type: "integer", minimum: 1, maximum: 3 },
        colour: { type: "string", enum: ["r", "g"] },
        tags: { type: "array", items: { type: "string", enum: ["x", "y"] } },
        when: { type: "string", format: "date" },
      },
      required: ["name"],
    }),
  );
  const fields = parsed.ok && parsed.mode === "form" ? parsed.fields : [];

  it("accepts answers that fit and drops empty optional text", () => {
    expect(
      checkContent(fields, { name: "abc", size: 2, colour: "g", tags: ["x"], when: "" }),
    ).toEqual({ ok: true, content: { name: "abc", size: 2, colour: "g", tags: ["x"] } });
  });

  it("refuses missing, unknown, out-of-range and wrong-kind answers", () => {
    expect(checkContent(fields, {}).ok).toBe(false);
    expect(checkContent(fields, { name: "abc", other: 1 }).ok).toBe(false);
    expect(checkContent(fields, { name: "abcdef" }).ok).toBe(false);
    expect(checkContent(fields, { name: "a", size: 2.5 }).ok).toBe(false);
    expect(checkContent(fields, { name: "a", size: 9 }).ok).toBe(false);
    expect(checkContent(fields, { name: "a", colour: "b" }).ok).toBe(false);
    expect(checkContent(fields, { name: "a", tags: ["x", "x"] }).ok).toBe(false);
    expect(checkContent(fields, { name: "a", when: "tomorrow" }).ok).toBe(false);
  });
});

describe("checkElicitationUrl (EL-5)", () => {
  const connector = "https://mcp.example.com/mcp";
  it("offers https links on the connector's own host and its subdomains", () => {
    expect(checkElicitationUrl("https://mcp.example.com/pay?x=1", connector, [])).toEqual({
      ok: true,
      url: "https://mcp.example.com/pay?x=1",
      domain: "mcp.example.com",
    });
    expect(checkElicitationUrl("https://auth.mcp.example.com/", connector, []).ok).toBe(true);
  });

  it("refuses http, credentials in the link and other hosts", () => {
    expect(checkElicitationUrl("http://mcp.example.com/", connector, []).ok).toBe(false);
    expect(checkElicitationUrl("https://u:p@mcp.example.com/", connector, []).ok).toBe(false);
    expect(checkElicitationUrl("https://example.com/", connector, []).ok).toBe(false);
    expect(checkElicitationUrl("https://mcp.example.com.evil.test/", connector, []).ok).toBe(false);
    expect(checkElicitationUrl("javascript:alert(1)", connector, []).ok).toBe(false);
  });

  it("offers origins the site admin allows for the connector", () => {
    expect(
      checkElicitationUrl("https://pay.vendor.test/x", connector, ["https://pay.vendor.test"]).ok,
    ).toBe(true);
    expect(
      checkElicitationUrl("https://a.vendor.test/x", connector, ["https://*.vendor.test"]).ok,
    ).toBe(true);
    expect(
      checkElicitationUrl("https://vendor.test/x", connector, ["https://*.vendor.test"]).ok,
    ).toBe(false);
    expect(
      checkElicitationUrl("https://pay.vendor.test:8443/x", connector, ["https://pay.vendor.test"])
        .ok,
    ).toBe(false);
  });
});

describe("planElicitation (KOBE-986 decisions)", () => {
  it("asks the member in an attended run, for the shorter of the setting and the call", () => {
    expect(planElicitation(base)).toEqual({
      kind: "ask",
      card: { mode: "form", message: "Delete the issue?", fields: [] },
      waitMs: 600_000,
    });
    expect(planElicitation({ ...base, maxWaitMs: 120_000 })).toMatchObject({ waitMs: 120_000 });
  });

  it("declines secrets and foreign links whoever is there (EL-3, EL-5)", () => {
    expect(
      planElicitation({
        ...base,
        request: form({ type: "object", properties: { token: { type: "string" } } }),
      }),
    ).toMatchObject({ kind: "answer", action: "decline", by: "kaiju", reason: "secret_fields" });
    expect(planElicitation({ ...base, request: url("https://evil.test/") })).toMatchObject({
      kind: "answer",
      action: "decline",
      reason: "url_not_allowed",
      mode: "url",
    });
  });

  it("shows URL mode with the full domain", () => {
    expect(planElicitation({ ...base, request: url("https://mcp.example.com/sign") })).toEqual({
      kind: "ask",
      card: {
        mode: "url",
        message: "Sign the form",
        url: "https://mcp.example.com/sign",
        url_domain: "mcp.example.com",
      },
      waitMs: 600_000,
    });
  });

  it("declines in unattended runs (EL-1)", () => {
    expect(planElicitation({ ...base, unattended: true })).toEqual({
      kind: "answer",
      action: "decline",
      by: "kaiju",
      reason: "unattended",
      mode: "confirm",
    });
    const data = form({ type: "object", properties: { name: { type: "string" } } });
    expect(
      planElicitation({ ...base, unattended: true, allowRule: "user", request: data }),
    ).toMatchObject({ action: "decline", reason: "unattended", mode: "form" });
  });

  it("accepts a confirm-only request a remembered approval or allow rule covers (EL-1b)", () => {
    expect(planElicitation({ ...base, unattended: true, allowRule: "user" })).toEqual({
      kind: "answer",
      action: "accept",
      by: "rule",
      reason: "remembered_approval",
      mode: "confirm",
    });
    expect(planElicitation({ ...base, unattended: true, allowRule: "team" })).toMatchObject({
      action: "accept",
      reason: "allow_rule",
    });
  });

  it("declines when the call has no time left to ask", () => {
    expect(planElicitation({ ...base, maxWaitMs: 10 })).toMatchObject({
      kind: "answer",
      action: "decline",
      reason: "not_shown",
    });
  });
});
