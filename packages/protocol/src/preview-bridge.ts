import { z } from "zod";

/**
 * The preview tools of a rendered HTML page (KOBE-880, html-iteration HI12). The workspace frame
 * routes put {@link PREVIEW_BRIDGE} in every workspace HTML document they serve, after the WebRTC
 * guard: an inline script, which the frames' CSP already allows (`script-src 'unsafe-inline'`);
 * no header changes. It reports the page's script errors and, while the host asks for it, the
 * element the member clicks, to `window.parent` over `postMessage`. It never reads anything from
 * the network (the frame has none) and is no way into Kaiju's origin (the frame's origin stays
 * opaque). Its messages are untrusted: the page's own scripts can post the same shapes, so the
 * host checks the source window and parses every message with {@link previewFrameMessageSchema}.
 */

/** Marks the bridge's messages (both directions). */
export const PREVIEW_MESSAGE_TAG = "kaiju-preview";
/** The most errors one page load reports; later ones are dropped in the frame. */
export const PREVIEW_ERRORS_MAX = 50;
export const PREVIEW_ERROR_MESSAGE_MAX = 500;
export const PREVIEW_PICK_TEXT_MAX = 80;
export const PREVIEW_PICK_SELECTOR_MAX = 200;
export const PREVIEW_PICK_TAG_MAX = 40;
export const PREVIEW_PICK_ID_MAX = 100;
/** Element indexes and line numbers are bounded like any other field. */
const COUNT_MAX = 1_000_000;

const position = z.number().int().min(1).max(COUNT_MAX);

/** A script error in the page (`error` or `unhandledrejection`). */
const errorMessageSchema = z.strictObject({
  tag: z.literal(PREVIEW_MESSAGE_TAG),
  type: z.literal("error"),
  message: z.string().min(1).max(PREVIEW_ERROR_MESSAGE_MAX),
  line: position.optional(),
  column: position.optional(),
});

/** The element the member clicked in pick mode. */
const pickMessageSchema = z.strictObject({
  tag: z.literal(PREVIEW_MESSAGE_TAG),
  type: z.literal("pick"),
  /** Lower-case tag name. */
  element: z
    .string()
    .min(1)
    .max(PREVIEW_PICK_TAG_MAX)
    .regex(/^[a-z][a-z0-9-]*$/),
  text: z.string().max(PREVIEW_PICK_TEXT_MAX),
  selector: z.string().min(1).max(PREVIEW_PICK_SELECTOR_MAX),
  /** Its position among the document's elements of that tag (0-based), to find its line. */
  index: z.number().int().min(0).max(COUNT_MAX),
  id: z.string().max(PREVIEW_PICK_ID_MAX).optional(),
});

/** Pick mode ended in the page without a pick (Escape). */
const pickEndSchema = z.strictObject({
  tag: z.literal(PREVIEW_MESSAGE_TAG),
  type: z.literal("pick-end"),
});

/** Every message the host accepts from the frame. */
export const previewFrameMessageSchema = z.discriminatedUnion("type", [
  errorMessageSchema,
  pickMessageSchema,
  pickEndSchema,
]);
export type PreviewFrameMessage = z.infer<typeof previewFrameMessageSchema>;
export type PreviewPick = z.infer<typeof pickMessageSchema>;
export type PreviewError = z.infer<typeof errorMessageSchema>;

/** The host's only message to the frame: pick mode on or off. */
export interface PreviewHostMessage {
  readonly tag: typeof PREVIEW_MESSAGE_TAG;
  readonly type: "pick";
  readonly on: boolean;
}

/**
 * The bridge's script body (ES5, no network, no eval, no HTML from messages). It accepts a
 * message only from `window.parent` and only `{tag, type: "pick", on}`; it posts to the parent
 * with target `*`, since the frame cannot know its parent's origin (frame-ancestors 'self' keeps
 * the parent Kaiju's page) and it sends only what the page itself shows.
 */
export const PREVIEW_BRIDGE_JS =
  "(function(){" +
  "var P=window.parent;if(!P||P===window)return;" +
  `var T=${JSON.stringify(PREVIEW_MESSAGE_TAG)},sent=0,picking=false,hover=null,saved=null;` +
  "function post(m){m.tag=T;try{P.postMessage(m,'*')}catch(e){}}" +
  "function cut(s,n){s=String(s==null?'':s).replace(/\\s+/g,' ').replace(/^ | $/g,'');" +
  "return s.length>n?s.slice(0,n-1)+'\\u2026':s}" +
  "function num(v){return typeof v==='number'&&v>=1&&v<=1e6?Math.floor(v):undefined}" +
  "function report(msg,line,col){" +
  `if(sent>=${PREVIEW_ERRORS_MAX})return;sent++;` +
  `var m={type:'error',message:cut(msg,${PREVIEW_ERROR_MESSAGE_MAX})||'Script error'};` +
  "var l=num(line),c=num(col);if(l)m.line=l;if(c)m.column=c;post(m)}" +
  "window.addEventListener('error',function(e){" +
  "if(typeof ErrorEvent!=='undefined'&&e instanceof ErrorEvent)report(e.message,e.lineno,e.colno)" +
  "},true);" +
  "window.addEventListener('unhandledrejection',function(e){var r=e&&e.reason;" +
  "report('Unhandled promise rejection: '+(r&&r.message?r.message:String(r)))});" +
  "function unmark(){if(!hover)return;" +
  "if(saved===null)hover.removeAttribute('style');else hover.setAttribute('style',saved);" +
  "hover=null}" +
  "function mark(el){if(el===hover)return;unmark();if(!el||el.nodeType!==1)return;" +
  "hover=el;saved=el.getAttribute('style');" +
  "el.style.outline='2px solid #2563eb';el.style.outlineOffset='-2px'}" +
  "function selector(el){var parts=[],n=el;" +
  "for(var d=0;n&&n.nodeType===1&&d<4;d++){var t=n.tagName.toLowerCase();" +
  "if(n.id&&/^[A-Za-z][\\w-]*$/.test(n.id)){parts.unshift(t+'#'+n.id);break}" +
  "var c='';if(n.classList&&n.classList.length)" +
  "c='.'+Array.prototype.slice.call(n.classList,0,2).join('.');" +
  "var p=n.parentElement,s='';if(p){var same=[];" +
  "for(var i=0;i<p.children.length;i++)if(p.children[i].tagName===n.tagName)same.push(p.children[i]);" +
  "if(same.length>1)s=':nth-of-type('+(same.indexOf(n)+1)+')'}" +
  "parts.unshift(t+c+s);if(t==='body'||!p)break;n=p}" +
  `return cut(parts.join(' > '),${PREVIEW_PICK_SELECTOR_MAX})}` +
  "function stop(){picking=false;unmark()}" +
  "function pick(el){var t=el.tagName.toLowerCase();" +
  "var all=document.getElementsByTagName(el.tagName),idx=0;" +
  "for(var i=0;i<all.length;i++)if(all[i]===el){idx=i;break}" +
  `var m={type:'pick',element:cut(t,${PREVIEW_PICK_TAG_MAX}),` +
  `text:cut(el.innerText||el.textContent,${PREVIEW_PICK_TEXT_MAX}),` +
  "selector:selector(el),index:idx};" +
  `if(el.id)m.id=cut(el.id,${PREVIEW_PICK_ID_MAX});post(m)}` +
  "document.addEventListener('mouseover',function(e){if(picking)mark(e.target)},true);" +
  "function swallow(e){if(!picking)return;e.preventDefault();e.stopPropagation();" +
  "if(e.stopImmediatePropagation)e.stopImmediatePropagation()}" +
  "document.addEventListener('mousedown',swallow,true);" +
  "document.addEventListener('mouseup',swallow,true);" +
  "document.addEventListener('click',function(e){if(!picking)return;swallow(e);" +
  "var el=e.target;stop();if(el&&el.nodeType===1)pick(el)},true);" +
  "document.addEventListener('keydown',function(e){" +
  "if(picking&&e.key==='Escape'){swallow(e);stop();post({type:'pick-end'})}},true);" +
  "window.addEventListener('message',function(e){if(e.source!==P)return;var d=e.data;" +
  "if(!d||typeof d!=='object'||d.tag!==T||d.type!=='pick'||typeof d.on!=='boolean')return;" +
  "if(d.on)picking=true;else stop()})" +
  "})()";

/** The bridge as the inline script the frame routes put in a workspace HTML document. */
export const PREVIEW_BRIDGE = `<script>${PREVIEW_BRIDGE_JS}</script>`;
