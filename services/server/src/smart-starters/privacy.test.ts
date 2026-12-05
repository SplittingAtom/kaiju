import { describe, expect, it } from "vitest";
import { privacyContext, privacyReject } from "./privacy.js";

const ctx = privacyContext(
  [
    { userId: "u1", text: "Summarise last week's sales for the Northwind account by region" },
    { userId: "u2", text: "Weekly sales summary by region" },
    { userId: "u3", text: "summarize sales per region" },
    { userId: "u1", text: "chart of the orders table in lakehouse" },
    { userId: "u2", text: "Lakehouse table chart" },
    { userId: "u3", text: "plot a chart from a lakehouse table" },
    { userId: "u4", text: "Ask Priya about the onboarding checklist" },
    { userId: "u4", text: "acme invoices overdue" },
    { userId: "u4", text: "Globex renewal terms" },
    { userId: "u5", text: "weekly sales summary" },
  ],
  [
    { name: "Priya Raman", email: "priya.raman@example.test" },
    { name: "Bob", email: "bob@example.test" },
  ],
);

describe("privacyReject (KOBE-894, privacy rule 2)", () => {
  it("lets a generic, reworded starter through", () => {
    expect(privacyReject("Summarise recent sales by region", ctx)).toBeUndefined();
    expect(privacyReject("Show a lakehouse table as a chart", ctx)).toBeUndefined();
    expect(privacyReject("Export the results as a CSV file", ctx)).toBeUndefined();
  });

  it("refuses a run of four or more words of member wording", () => {
    expect(privacyReject("Please summarise last week's sales figures", ctx)).toBe("verbatim");
    expect(privacyReject("Make a chart of the orders table", ctx)).toBe("verbatim");
  });

  it("refuses a whole short title copied", () => {
    expect(privacyReject("Weekly sales summary", ctx)).toBe("verbatim");
    expect(privacyReject("Give me a weekly sales summary.", ctx)).toBe("verbatim");
  });

  it("refuses member names and e-mail parts, whatever the case", () => {
    expect(privacyReject("Ask priya for the plan", ctx)).toBe("name");
    expect(privacyReject("Review the plan with Raman", ctx)).toBe("name");
  });

  it("refuses proper nouns taken from the conversations", () => {
    expect(privacyReject("Review the northwind account", ctx)).toBe("proper_noun");
  });

  it("refuses a word fewer than three members used, whatever its case or place", () => {
    // A lower-case customer name one member used.
    expect(privacyReject("Chase the acme invoices", ctx)).toBe("rare_word");
    // A name as the first word (no capital tells it apart).
    expect(privacyReject("Globex contract checklist", ctx)).toBe("rare_word");
    // Any word only one or two members used ("plot", "overdue").
    expect(privacyReject("Plot recent sales", ctx)).toBe("rare_word");
    expect(privacyReject("Summarise overdue sales", ctx)).toBe("rare_word");
  });

  it("refuses look-alike characters", () => {
    // A Cyrillic "Ѕ" (U+0405) in a Latin sentence.
    expect(privacyReject("Ѕummarise recent sales by region", ctx)).toBe("confusable");
    // Full-width letters and invisible characters.
    expect(privacyReject("Summarise recent ｓales", ctx)).toBe("confusable");
    expect(privacyReject("Summarise re​cent sales", ctx)).toBe("confusable");
  });

  it("refuses capitalised words inside a sentence (a likely name)", () => {
    expect(privacyReject("Summarise the Contoso pipeline", ctx)).toBe("capitalised");
    // Generic acronyms are fine.
    expect(privacyReject("Turn a PDF into a summary", ctx)).toBeUndefined();
  });

  it("refuses numbers, links, addresses and identifiers", () => {
    expect(privacyReject("Summarise sales for Q4", ctx)).toBe("number");
    expect(privacyReject("Summarise sales for the last three weeks of 2026", ctx)).toBe("number");
    expect(privacyReject("Open https://intranet.example/x", ctx)).toBe("link");
    expect(privacyReject("Open intranet.example.com", ctx)).toBe("link");
    expect(privacyReject("Mail the team at sales@", ctx)).toBe("address");
    expect(privacyReject("Query the sales_orders table", ctx)).toBe("identifier");
    expect(privacyReject("Look at the salesOrders table", ctx)).toBe("identifier");
    expect(privacyReject("Open reports/weekly", ctx)).toBe("identifier");
    expect(privacyReject("Open the report.xlsx file", ctx)).toBe("identifier");
    expect(privacyReject("Check `orders`", ctx)).toBe("identifier");
  });

  it("refuses quoted text (a likely quotation)", () => {
    expect(privacyReject('Explain what "fast close" means', ctx)).toBe("quote");
  });
});
