// KOBE-1104 (review I-1): tests wait for what they expect to see, never for a fixed time. A fixed
// sleep before an assertion was the cause of most flake fixes since 2026-11 (an audit row or a
// background write read too early on a slower runner). Use `waitFor` from
// `@kaiju/protocol/testing` (docs/development.md, "Waiting in tests").
//
// Flagged, when awaited outside a loop:
//   await new Promise((r) => setTimeout(r, N))        (any executor that hands resolve to a timer)
//   await sleep(N) / delay(N)                         (a helper by either name)
//   await wait(300) / pause(300)                      (only with a single number literal)
//   await setTimeout(N) / timers.setTimeout(N)        (node:timers/promises)
// Not flagged: a timer inside a loop (a poll loop's tick: the loop checks a condition), a timer
// that is not awaited (a Promise.race timeout, a test of a timer), fake timers.
// The rare legitimate case (testing that something does NOT happen within a window, a timer
// itself): `// eslint-disable-next-line kaiju/no-test-sleep -- <reason>`.

const SLEEP_NAMES = new Set(["sleep", "delay", "setTimeout"]);
// Common words for other helpers too (`pause(thread)`), so only with a single literal number.
const SLEEP_WORDS = new Set(["wait", "pause"]);
const LOOPS = new Set([
  "ForStatement",
  "ForInStatement",
  "ForOfStatement",
  "WhileStatement",
  "DoWhileStatement",
]);
const FUNCTIONS = new Set(["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"]);

function calleeName(callee) {
  if (callee.type === "Identifier") return callee.name;
  if (
    callee.type === "MemberExpression" &&
    !callee.computed &&
    callee.property.type === "Identifier"
  )
    return callee.property.name;
  return undefined;
}

function isTimerCall(node) {
  return node?.type === "CallExpression" && calleeName(node.callee) === "setTimeout";
}

/** `new Promise((r) => setTimeout(r, N))` and the block-bodied forms of it. */
function isSleepPromise(node) {
  if (node.type !== "NewExpression") return false;
  if (node.callee.type !== "Identifier" || node.callee.name !== "Promise") return false;
  const executor = node.arguments[0];
  if (!executor || !FUNCTIONS.has(executor.type)) return false;
  const body = executor.body;
  if (body.type !== "BlockStatement") return isTimerCall(body);
  return (
    body.body.length === 1 &&
    body.body[0].type === "ExpressionStatement" &&
    isTimerCall(body.body[0].expression)
  );
}

function isSleepCall(node) {
  if (node.type !== "CallExpression") return false;
  const name = calleeName(node.callee);
  if (name && SLEEP_WORDS.has(name)) {
    const [only, ...rest] = node.arguments;
    return rest.length === 0 && only?.type === "Literal" && typeof only.value === "number";
  }
  if (!name || !SLEEP_NAMES.has(name)) return false;
  // setTimeout(fn, N) is not a promise; only the timers/promises form (a delay first) sleeps.
  // setTimeout(fn, N) returns a handle, not a promise; awaited with a delay first it is the
  // timers/promises form.
  if (name === "setTimeout") return !!node.arguments[0] && !FUNCTIONS.has(node.arguments[0].type);
  return node.arguments.length >= 1;
}

function insideLoop(node) {
  for (let p = node.parent; p; p = p.parent) {
    if (LOOPS.has(p.type)) return true;
    if (FUNCTIONS.has(p.type)) return false;
  }
  return false;
}

export const noTestSleep = {
  meta: {
    type: "problem",
    docs: { description: "Disallow fixed sleeps in tests; wait for a condition instead." },
    schema: [],
    messages: {
      sleep:
        "Fixed sleep in a test: wait for the effect instead (waitFor from @kaiju/protocol/testing). " +
        "If the wait is the point of the test: // eslint-disable-next-line kaiju/no-test-sleep -- <reason>",
    },
  },
  create(context) {
    return {
      AwaitExpression(node) {
        const arg = node.argument;
        if (!arg || !(isSleepPromise(arg) || isSleepCall(arg))) return;
        if (insideLoop(node)) return;
        context.report({ node, messageId: "sleep" });
      },
    };
  },
};

export default { meta: { name: "kaiju" }, rules: { "no-test-sleep": noTestSleep } };
