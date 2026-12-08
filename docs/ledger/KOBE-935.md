# KOBE-935 — open-link-dialog test flake

- **Root cause:** Radix `FocusScope` restores focus on close in a `setTimeout(0)` after the dialog
  content unmounts (that is where `onCloseAutoFocus` runs and our `focusAfter` moves focus to the
  card). The test asserted `document.activeElement` straight after `await act(...)`, which only
  sometimes let that macrotask run first; otherwise focus was still on `<body>` (the removed
  Cancel button's fallback). Test timing only, not a product race: between unmount and the timer,
  focus sits on `<body>`, never the app's frame.
- **Fix:** the test waits (`waitFor`) for focus to reach the card, and now also records every
  `focus` event on the frame stand-in and asserts there are none, so "never back to the frame"
  is checked across the whole close, not at one instant. No product change.
- **Proof:** reproduced 1 failure in 15 runs before; 0 failures in 50 runs after; web shard 1/3
  (`--shard=1/3 --maxWorkers=3`) passes.
- **Docs:** no guide change: test-only, nothing a member, admin or agent sees changes.
