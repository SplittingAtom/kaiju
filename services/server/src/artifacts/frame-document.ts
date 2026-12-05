import { PREVIEW_BRIDGE } from "@kaiju/protocol";
import {
  mayLoadAppFrame,
  WEBRTC_GUARD,
  withLeadingScripts,
  withWebRtcGuard,
} from "../connectors/app-frame.js";
import { svgDocument } from "./serve.js";

/**
 * The documents of the artifact and workspace frames (KOBE-690, applying the KOBE-437 decision of
 * the MCP App frames): agent-written HTML starts with the WebRTC guard, for browsers that ignore
 * the CSP's `webrtc 'block'`, and loads only as an iframe of Kaiju's own page.
 */

/** An html artifact, or an svg wrapped in a document, with the WebRTC guard first. */
export function artifactFrameDocument(kind: "html" | "svg", text: string): string {
  return withWebRtcGuard(kind === "svg" ? svgDocument(text) : text);
}

/**
 * What every workspace frame document starts with: the WebRTC guard, then the preview tools'
 * bridge (KOBE-880, html-iteration HI12: page errors and element picks to the host over
 * `postMessage`). Both are inline scripts, which the frame's CSP already allows; the headers are
 * unchanged. No newline, so the page's script error lines are the file's lines.
 */
export const WORKSPACE_FRAME_PREFIX = WEBRTC_GUARD + PREVIEW_BRIDGE;

/**
 * A workspace HTML file (read as UTF-8, as its content-type says) with the guard and the preview
 * bridge first. Serves the workspace, proposal, file version and project commit frames.
 */
export function workspaceFrameDocument(bytes: Buffer): string {
  return withLeadingScripts(bytes.toString("utf8"), WORKSPACE_FRAME_PREFIX);
}

/**
 * Whether a request may load an artifact or workspace frame: from Kaiju's own page and, when the
 * browser says what it loads, only as an iframe. A top-level copy would leave the page's
 * `frame-src` and could navigate itself anywhere; downloads use the attachment routes instead.
 */
export const mayLoadFrame = mayLoadAppFrame;
