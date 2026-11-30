"use strict";
/*
 * Stand-in for elkjs (KOBE-861). mermaid 12 lists elkjs as a dependency and imports
 * `elkjs/lib/elk.bundled.js` from its lazily loaded ELK layout chunk. Kaiju makes `layout` a
 * mermaid secure key (apps/web/lib/chat/mermaid.ts), so no diagram can ask for ELK and this is
 * never constructed. elkjs itself is EPL-2.0 OR GPL-3.0, outside Kaiju's licence family, so
 * pnpm-workspace.yaml overrides it with this package. If anything does reach it, it fails loudly.
 */
const MESSAGE =
  "elkjs is not shipped in Kaiju (KOBE-861): mermaid must lay out with dagre; " +
  "check that `layout` is still in MERMAID_CONFIG.secure";

class ELK {
  constructor() {
    throw new Error(MESSAGE);
  }

  layout() {
    return Promise.reject(new Error(MESSAGE));
  }
}

module.exports = ELK;
module.exports.default = ELK;
module.exports.ELK_STUB_MESSAGE = MESSAGE;
