/**
 * "What Kaiju knows" (KOBE-383): the renderer lives in `@kaiju/protocol`
 * (`semantic-memory/render.ts`) since KOBE-956, so the server's Memory Workbench preview and the
 * sandbox draw the block with one function. Re-exported here for the sandbox's callers.
 */
export {
  HELD_HEADER,
  KNOWN_HEADER,
  PICKS_HEADER,
  PRE_RENAME_HEADERS,
  headerForms,
  preamble,
  renderedStatement,
  semanticCapBytes,
  semanticContextText,
  type SemanticRender,
  type SemanticSection,
} from "@kaiju/protocol";
