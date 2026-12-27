// KOBE-1104: what kaiju/no-test-sleep flags and what it leaves alone.
import { describe, it } from "node:test";
import { RuleTester } from "eslint";
import tseslint from "typescript-eslint";
import { noTestSleep } from "./no-test-sleep.mjs";

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const tester = new RuleTester({
  languageOptions: { parser: tseslint.parser, ecmaVersion: 2024, sourceType: "module" },
});
const errors = [{ messageId: "sleep" }];
const inAsync = (body) => `async function t() {\n${body}\n}`;

tester.run("kaiju/no-test-sleep", noTestSleep, {
  valid: [
    // A poll loop's tick: the loop checks a condition.
    inAsync("while (!done()) await new Promise((r) => setTimeout(r, 20));"),
    inAsync("for (let i = 0; i < 50; i++) { if (ok()) break; await sleep(10); }"),
    // Not awaited: a race timeout, a timer under test.
    inAsync("await Promise.race([p, new Promise((r) => setTimeout(r, 100))]);"),
    inAsync("const t = setTimeout(fn, 100); clearTimeout(t);"),
    inAsync("await waitFor(() => row(), { timeout: 2000 });"),
    inAsync("await vi.advanceTimersByTimeAsync(1000);"),
    inAsync("await new Promise((r) => r(1));"),
    inAsync("await fetchDelay();"),
    inAsync("await pause(w, threadId, 1);"),
    inAsync("await wait(ms);"),
  ],
  invalid: [
    { code: inAsync("await new Promise((r) => setTimeout(r, 100));"), errors },
    { code: inAsync("await new Promise((resolve) => { setTimeout(resolve, 100); });"), errors },
    { code: inAsync("await new Promise((r) => setTimeout(() => r(undefined), 100));"), errors },
    { code: inAsync("await sleep(200);"), errors },
    { code: inAsync("await delay(200);"), errors },
    { code: inAsync("await wait(300);"), errors },
    { code: inAsync("await setTimeout(200);"), errors },
    { code: inAsync("await timers.setTimeout(200);"), errors },
    { code: inAsync("await h.sleep(ms);"), errors },
    // A loop around the function does not exempt the sleep inside it.
    {
      code: inAsync("for (const x of xs) { await run(async () => { await sleep(10); }); }"),
      errors,
    },
  ],
});
