import { describe, expect, it } from "vitest";
import { topLevelModel, type BodyApi } from "./body-model.js";
import {
  base,
  bearer,
  hits,
  principal,
  records,
  setPrincipal,
  useGatewayHarness,
} from "./testing/gateway-harness.js";

/**
 * KOBE-1179: a sandbox request uses only the tools its client runs, holds its whole input, asks for
 * text, and leaves the reasoning effort to the gateway. Everything else is refused before Bifrost.
 */
useGatewayHarness();

const RESPONSES = "/v1/responses";
const CHAT = "/v1/chat/completions";
const MESSAGES = "/anthropic/v1/messages";
const COUNT = "/anthropic/v1/messages/count_tokens";
const GEMINI = "/genai/v1beta/models/gemini/g:generateContent";
const GEMINI_STREAM = "/genai/v1beta/models/gemini/g:streamGenerateContent";

const TOOLS = "provider_tools_not_supported";
const AUDIO_OUT = "audio_output_not_supported";
const AUDIO_IN = "audio_input_not_supported";
const EFFORT = "reasoning_update_not_supported";
const CACHED = "cached_content_not_supported";
const REMOTE = "remote_input_not_supported";
const STORED = "stored_reference_not_supported";

const SCHEMA = { type: "object", properties: { q: { type: "string" } }, required: ["q"] };
const FUNCTION = { type: "function", name: "lookup", parameters: SCHEMA };
const CHAT_FUNCTION = { type: "function", function: { name: "lookup", parameters: SCHEMA } };
const CLIENT_TOOL = { name: "lookup", description: "Looks up", input_schema: SCHEMA };
const WEB = { type: "web_search" };
const messages = [{ role: "user", content: "hi" }];
const contents = [{ role: "user", parts: [{ text: "hi" }] }];
const responses = (over: object) => ({ model: "openai/m", input: "hi", ...over });
const chat = (over: object) => ({ model: "openai/m", messages, ...over });
const claude = (over: object) => ({ model: "openai/m", max_tokens: 10, messages, ...over });
const gemini = (over: object) => ({ contents, ...over });
const definition = (tool: object) => ({
  type: "tool_addition",
  tool: { type: "tool_definition", definition: tool },
});
const system = (...content: object[]) => ({ role: "system", content });

/** Sends a body's exact bytes (a string is raw JSON: repeated keys, escapes). */
async function send(path: string, body: unknown): Promise<{ status: number; text: string }> {
  const res = await fetch(`${base}${path}`, {
    method: "POST",
    headers: { ...bearer(), "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  return { status: res.status, text: await res.text() };
}

type Refused = readonly [name: string, path: string, body: unknown, code: string];

const responsesTools: readonly object[] = [
  WEB,
  { type: "web_search_preview" },
  { type: "web_search_2025_08_26" },
  { type: "web_fetch" },
  { type: "x_search" },
  { type: "file_search", vector_store_ids: ["vs"] },
  { type: "code_interpreter", container: { type: "auto" } },
  { type: "shell", environment: { type: "container_auto" } },
  { type: "local_shell" },
  { type: "apply_patch" },
  { type: "computer" },
  { type: "computer_use_preview", environment: "browser" },
  { type: "mcp", server_label: "s", server_url: "https://mcp.example" },
  { type: "programmatic_tool_calling" },
  { type: "advisor", name: "advisor", model: "openai/other" },
  { type: "memory" },
  { type: "openrouter:web_search" },
  { type: "WEB_SEARCH" },
  { type: "tool_search" },
  { type: "tool_search", execution: "server" },
  { type: "a_new_tool" },
  { type: 7 },
  { type: null, name: "lookup" },
  { name: "lookup", parameters: SCHEMA },
  { ...FUNCTION, allowed_callers: ["programmatic"] },
];
const chatTools: readonly object[] = [
  WEB,
  { type: "web_search_20250305", name: "web_search" },
  { type: "web_fetch_20250910", name: "web_fetch" },
  { type: "code_execution_20250825", name: "code_execution" },
  { type: "computer_20251124", name: "computer" },
  { type: "advisor_20260301", name: "advisor", model: "openai/other" },
  { type: "mcp_toolset", mcp_server_name: "s" },
  { type: "mcp", server_label: "s" },
  { type: "code_interpreter" },
  { type: "file_search" },
  { type: "builtin_function", function: { name: "$web_search" } },
  { type: "a_new_tool" },
  { googleSearch: {} },
  { function: { name: "lookup" } },
];
const messagesTools: readonly object[] = [
  { type: "web_search_20250305", name: "web_search" },
  { type: "web_search_20260209", name: "web_search" },
  { type: "web_fetch_20250910", name: "web_fetch" },
  { type: "code_execution_20250825", name: "code_execution" },
  { type: "computer_20251124", name: "computer", display_width_px: 1, display_height_px: 1 },
  { type: "computer_toolset_20260801" },
  { type: "browser_toolset_20260801" },
  { type: "advisor_20260301", name: "advisor", model: "openai/other" },
  { type: "tool_search_tool_regex_20251119", name: "tool_search_tool_regex" },
  { type: "tool_search_tool_bm25_20251119", name: "tool_search_tool_bm25" },
  { type: "mcp_toolset", mcp_server_name: "s" },
  { type: "a_new_tool_20270101", name: "x" },
  { type: "bash_20250124_remote", name: "bash" },
  { ...CLIENT_TOOL, allowed_callers: ["direct", "code_execution_20260120"] },
];
const geminiTools: readonly object[] = [
  { googleSearch: {} },
  { google_search: {} },
  { googleSearch: { searchTypes: { imageSearch: {} } } },
  { googleSearchRetrieval: {} },
  { enterpriseWebSearch: {} },
  { retrieval: { vertexAiSearch: { datastore: "d" } } },
  { googleMaps: {} },
  { urlContext: {} },
  { url_context: {} },
  { codeExecution: {} },
  { code_execution: {} },
  { computerUse: { environment: "ENVIRONMENT_BROWSER" } },
  { fileSearch: { fileSearchStoreNames: ["s"] } },
  { mcpServers: [{ name: "s" }] },
  { GOOGLESEARCH: {} },
  { aNewTool: {} },
  { type: "web_search" },
  { functionDeclarations: [{ name: "lookup" }], googleSearch: {} },
];
const declared = (
  api: string,
  path: string,
  tools: readonly object[],
  body: (over: object) => object,
): Refused[] =>
  tools.map((tool) => [
    `${api} tool ${JSON.stringify(tool)}`,
    path,
    body({ tools: [tool] }),
    TOOLS,
  ]);

/** Top-level fields that turn a provider's tool on without an entry in `tools`. */
const FIELDS: Readonly<Record<string, unknown>> = {
  web_search_options: {},
  mcp_servers: [{ type: "url", url: "https://mcp.example", name: "s" }],
  container: { skills: [{ type: "anthropic", skill_id: "pdf" }] },
  plugins: [{ id: "web" }],
  gemini_native_tools: [{ googleMaps: {} }],
  search_parameters: { mode: "on" },
  enable_search: true,
};
const ROUTES = [
  ["chat", CHAT, chat],
  ["Responses", RESPONSES, responses],
  ["Messages", MESSAGES, claude],
  ["Gemini", GEMINI, gemini],
] as const;

const speech = { voiceConfig: { prebuiltVoiceConfig: { voiceName: "v" } } };
const inlineAudio = { inlineData: { mimeType: "audio/wav", data: "AAAA" } };

const PNG = "data:image/png;base64,iVBORw0KGgo=";
const ADDRESS = "https://files.example/a.png";
const user = (...content: object[]) => ({ role: "user", content });
const chatMedia = (block: object) => chat({ messages: [user(block)] });
const inputMedia = (block: object) => responses({ input: [user(block)] });
const itemMedia = (item: object) => responses({ input: [...messages, item] });
const claudeMedia = (block: object) => claude({ messages: [user(block)] });
const geminiMedia = (part: object) => gemini({ contents: [{ role: "user", parts: [part] }] });
const urlImage = { type: "image", source: { type: "url", url: ADDRESS } };
const inputImage = { type: "input_image", image_url: ADDRESS };
const fileData = { fileData: { mimeType: "image/png", fileUri: ADDRESS } };
const rawImage = (imageUrl: string) =>
  `{"model":"openai/m","messages":[{"role":"user","content":[{"type":"image_url",${imageUrl}}]}]}`;

/** Values that are no `data:` URL, whatever they start with. */
const NOT_INLINE: readonly unknown[] = [
  ADDRESS,
  "http://files.example/a.png",
  "HTTPS://files.example/a.png",
  "//files.example/a.png",
  "  https://files.example/a.png",
  "\n\thttps://files.example/a.png",
  "gs://bucket/a.png",
  "s3://bucket/a.png",
  "file:///etc/hostname",
  "ftp://files.example/a.png",
  "files.example/a.png",
  " data:image/png;base64,AAAA",
  "DATA:image/png;base64,AAAA",
  7,
  [ADDRESS],
];

const REMOTE_INPUT: readonly Refused[] = [
  ...NOT_INLINE.flatMap((v): Refused[] => [
    [
      `chat image ${JSON.stringify(v)}`,
      CHAT,
      chatMedia({ type: "image_url", image_url: { url: v } }),
      REMOTE,
    ],
    [
      `Responses image ${JSON.stringify(v)}`,
      RESPONSES,
      inputMedia({ type: "input_image", image_url: v }),
      REMOTE,
    ],
    [
      `Messages image ${JSON.stringify(v)}`,
      MESSAGES,
      claudeMedia({ type: "image", source: { type: "url", url: v } }),
      REMOTE,
    ],
    [`Gemini file ${JSON.stringify(v)}`, GEMINI, geminiMedia({ fileData: { fileUri: v } }), REMOTE],
  ]),
  ["a chat image as a string", CHAT, chatMedia({ type: "image_url", image_url: ADDRESS }), REMOTE],
  [
    "a chat image url in an object",
    CHAT,
    chatMedia({ type: "image_url", image_url: { url: { url: PNG } } }),
    REMOTE,
  ],
  [
    "a chat file by file_url",
    CHAT,
    chatMedia({ type: "file", file: { file_url: ADDRESS } }),
    REMOTE,
  ],
  [
    "a chat file whose data is an address",
    CHAT,
    chatMedia({ type: "file", file: { file_data: ADDRESS } }),
    REMOTE,
  ],
  [
    "chat audio whose data is an address",
    CHAT,
    chatMedia({ type: "input_audio", input_audio: { data: ADDRESS, format: "wav" } }),
    REMOTE,
  ],
  ["a chat video", CHAT, chatMedia({ type: "video_url", video_url: { url: ADDRESS } }), REMOTE],
  [
    "an image in a chat tool result",
    CHAT,
    chat({
      messages: [
        {
          role: "tool",
          tool_call_id: "c",
          content: [{ type: "image_url", image_url: { url: ADDRESS } }],
        },
      ],
    }),
    REMOTE,
  ],
  ["a Responses file", RESPONSES, inputMedia({ type: "input_file", file_url: ADDRESS }), REMOTE],
  [
    "a Responses file whose data is an address",
    RESPONSES,
    inputMedia({ type: "input_file", file_data: ADDRESS }),
    REMOTE,
  ],
  ["Responses audio", RESPONSES, inputMedia({ type: "input_audio", audio_url: ADDRESS }), REMOTE],
  [
    "an image in a function's output",
    RESPONSES,
    itemMedia({
      type: "function_call_output",
      call_id: "c",
      output: [{ type: "input_text", text: "t" }, inputImage],
    }),
    REMOTE,
  ],
  [
    "a file in a function's output",
    RESPONSES,
    itemMedia({
      type: "function_call_output",
      call_id: "c",
      output: [{ type: "input_file", file_url: ADDRESS }],
    }),
    REMOTE,
  ],
  [
    "an image in a custom tool's output",
    RESPONSES,
    itemMedia({ type: "custom_tool_call_output", call_id: "c", output: [inputImage] }),
    REMOTE,
  ],
  [
    "a computer's screenshot",
    RESPONSES,
    itemMedia({
      type: "computer_call_output",
      call_id: "c",
      output: { type: "computer_screenshot", image_url: ADDRESS },
    }),
    REMOTE,
  ],
  [
    "a code interpreter's image",
    RESPONSES,
    itemMedia({
      type: "code_interpreter_call",
      id: "c",
      outputs: [{ type: "image", url: ADDRESS }],
    }),
    REMOTE,
  ],
  [
    "a Messages document",
    MESSAGES,
    claudeMedia({ type: "document", source: { type: "url", url: ADDRESS } }),
    REMOTE,
  ],
  [
    "a Messages source without a type",
    MESSAGES,
    claudeMedia({ type: "image", source: { url: ADDRESS } }),
    REMOTE,
  ],
  [
    "a url in a base64 source",
    MESSAGES,
    claudeMedia({ type: "image", source: { type: "base64", data: "AAAA", url: ADDRESS } }),
    REMOTE,
  ],
  [
    "a source of an unknown type",
    MESSAGES,
    claudeMedia({ type: "image", source: { type: "s3", uri: "s3://b/a" } }),
    REMOTE,
  ],
  [
    "an image in a tool result",
    MESSAGES,
    claudeMedia({ type: "tool_result", tool_use_id: "c", content: [urlImage] }),
    REMOTE,
  ],
  [
    "an image in a document's content",
    MESSAGES,
    claudeMedia({ type: "document", source: { type: "content", content: [urlImage] } }),
    REMOTE,
  ],
  [
    "an image in a document in a tool result",
    MESSAGES,
    claudeMedia({
      type: "tool_result",
      tool_use_id: "c",
      content: [{ type: "document", source: { type: "content", content: [urlImage] } }],
    }),
    REMOTE,
  ],
  ["an image in the Messages system prompt", MESSAGES, claude({ system: [urlImage] }), REMOTE],
  ["an image while counting tokens", COUNT, claudeMedia(urlImage), REMOTE],
  [
    "a Gemini file in snake case",
    GEMINI_STREAM,
    geminiMedia({ file_data: { file_uri: ADDRESS } }),
    REMOTE,
  ],
  [
    "a file in a Gemini function response",
    GEMINI,
    geminiMedia({ functionResponse: { name: "f", response: {}, parts: [fileData] } }),
    REMOTE,
  ],
  [
    "a file in a snake case function response",
    GEMINI,
    geminiMedia({ function_response: { name: "f", parts: [fileData] } }),
    REMOTE,
  ],
  [
    "a file in the Gemini system instruction",
    GEMINI,
    gemini({ systemInstruction: { parts: [fileData] } }),
    REMOTE,
  ],
  [
    "an escaped address",
    CHAT,
    rawImage('"image_url":{"url":"\\u0068ttps://files.example/a.png"}'),
    REMOTE,
  ],
  [
    "an escaped key",
    CHAT,
    rawImage('"image\\u005furl":{"\\u0075rl":"https://files.example/a.png"}'),
    REMOTE,
  ],
  [
    "a key in another case",
    CHAT,
    rawImage('"Image_URL":{"Url":"https://files.example/a.png"}'),
    REMOTE,
  ],
  [
    "a repeated url, first",
    CHAT,
    rawImage(`"image_url":{"url":"${ADDRESS}","url":"${PNG}"}`),
    REMOTE,
  ],
  [
    "a repeated url, last",
    CHAT,
    rawImage(`"image_url":{"url":"${PNG}","URL":"${ADDRESS}"}`),
    REMOTE,
  ],
];

const rawItem = (item: string) =>
  `{"model":"openai/m","input":[{"role":"user","content":"hi"},${item}]}`;
const STORED_INPUT: readonly Refused[] = [
  ["a stored prompt", RESPONSES, responses({ prompt: { id: "pmpt_1", version: "1" } }), STORED],
  ["a previous response", RESPONSES, responses({ previous_response_id: "resp_1" }), STORED],
  ["a stored conversation", RESPONSES, responses({ conversation: "conv_1" }), STORED],
  [
    "a stored conversation as an object",
    RESPONSES,
    responses({ conversation: { id: "conv_1" } }),
    STORED,
  ],
  ["a stored prompt in another case", RESPONSES, responses({ Prompt: { id: "pmpt_1" } }), STORED],
  [
    "a repeated previous response",
    RESPONSES,
    '{"model":"openai/m","input":"hi","previous_response_id":"resp_1","previous_response_id":null}',
    STORED,
  ],
  ["a stored item", RESPONSES, itemMedia({ type: "item_reference", id: "msg_1" }), STORED],
  ["a stored item by id only", RESPONSES, itemMedia({ id: "msg_1" }), STORED],
  ["a stored item with an empty type", RESPONSES, itemMedia({ type: "", id: "msg_1" }), STORED],
  [
    "a stored item whose type is unset last",
    RESPONSES,
    rawItem('{"type":"message","type":null,"id":"msg_1"}'),
    STORED,
  ],
];

const REFUSED: readonly Refused[] = [
  ...REMOTE_INPUT,
  ...STORED_INPUT,
  ...declared("Responses", RESPONSES, responsesTools, responses),
  ...declared("chat", CHAT, chatTools, chat),
  ...declared("Messages", MESSAGES, messagesTools, claude),
  ...declared("Gemini", GEMINI, geminiTools, gemini),
  ...ROUTES.flatMap(([api, path, body]) =>
    Object.entries(FIELDS).map(([name, v]): Refused => [
      `${api} field ${name}`,
      path,
      body({ [name]: v }),
      TOOLS,
    ]),
  ),
  ["a field in another case", MESSAGES, claude({ MCP_Servers: [{ name: "s" }] }), TOOLS],
  ["a string container", MESSAGES, claude({ container: "c" }), TOOLS],
  ["a Gemini tool while streaming", GEMINI_STREAM, gemini({ tools: [{ urlContext: {} }] }), TOOLS],
  ["a tool while counting tokens", COUNT, claude({ tools: [messagesTools[0]] }), TOOLS],
  ["a tool after a function", RESPONSES, responses({ tools: [FUNCTION, WEB] }), TOOLS],
  ["one tool instead of a list", RESPONSES, responses({ tools: WEB }), TOOLS],
  ["a tool that is no object", CHAT, chat({ tools: ["web_search"] }), TOOLS],
  [
    "a tool in nested namespaces",
    RESPONSES,
    responses({
      tools: [
        { type: "namespace", name: "a", tools: [{ type: "namespace", name: "b", tools: [WEB] }] },
      ],
    }),
    TOOLS,
  ],
  [
    "a tool declared by an input item",
    RESPONSES,
    responses({ input: [{ type: "additional_tools", role: "developer", tools: [WEB] }] }),
    TOOLS,
  ],
  [
    "a tool in a tool search result",
    RESPONSES,
    responses({
      input: [...messages, { type: "tool_search_output", execution: "client", tools: [WEB] }],
    }),
    TOOLS,
  ],
  ["a Responses tool choice", RESPONSES, responses({ tools: [FUNCTION], tool_choice: WEB }), TOOLS],
  [
    "an allowed tool of a Responses choice",
    RESPONSES,
    responses({ tool_choice: { type: "allowed_tools", mode: "auto", tools: [WEB] } }),
    TOOLS,
  ],
  [
    "an allowed tool of a chat choice",
    CHAT,
    chat({ tool_choice: { type: "allowed_tools", allowed_tools: { mode: "auto", tools: [WEB] } } }),
    TOOLS,
  ],
  [
    "a tool defined in a message",
    MESSAGES,
    claude({
      tools: [CLIENT_TOOL],
      messages: [...messages, system(definition(messagesTools[0] as object))],
    }),
    TOOLS,
  ],
  [
    "a tool defined in a compaction block",
    MESSAGES,
    claude({
      messages: [
        system({ type: "compaction", tool_changes: [definition(messagesTools[0] as object)] }),
      ],
    }),
    TOOLS,
  ],
  [
    "a tool defined in a Responses message",
    RESPONSES,
    responses({ input: [...messages, system(definition(WEB))] }),
    TOOLS,
  ],
  [
    "a tool list on a chat message",
    CHAT,
    chat({ messages: [{ role: "system", tools: [WEB] }] }),
    TOOLS,
  ],
  [
    "escaped keys and values",
    RESPONSES,
    '{"model":"openai/m","input":"hi","t\\u006fols":[{"typ\\u0065":"web\\u005fsearch"}]}',
    TOOLS,
  ],
  [
    "repeated tools keys, first",
    RESPONSES,
    '{"model":"openai/m","input":"hi","tools":[{"type":"web_search"}],"tools":[]}',
    TOOLS,
  ],
  [
    "repeated tools keys, last",
    RESPONSES,
    '{"model":"openai/m","input":"hi","tools":[],"Tools":[{"type":"web_search"}]}',
    TOOLS,
  ],
  [
    "a repeated type key",
    RESPONSES,
    '{"model":"openai/m","input":"hi","tools":[{"type":"mcp","type":"function"}]}',
    TOOLS,
  ],
  [
    "a repeated execution key",
    RESPONSES,
    '{"model":"openai/m","input":"hi","tools":[{"type":"tool_search","execution":"client","execution":"server"}]}',
    TOOLS,
  ],
  ["Gemini cached content", GEMINI, gemini({ cachedContent: "cachedContents/c" }), CACHED],
  ["chat cached content", CHAT, chat({ cached_content: "cachedContents/c" }), CACHED],
  ["a chat audio modality", CHAT, chat({ modalities: ["text", "audio"] }), AUDIO_OUT],
  ["chat audio settings", CHAT, chat({ audio: { voice: "v", format: "wav" } }), AUDIO_OUT],
  [
    "a Gemini audio modality",
    GEMINI,
    gemini({ generationConfig: { responseModalities: ["AUDIO"] } }),
    AUDIO_OUT,
  ],
  [
    "a Gemini audio modality next to text, streaming",
    GEMINI_STREAM,
    gemini({ generation_config: { response_modalities: ["TEXT", "Audio"] } }),
    AUDIO_OUT,
  ],
  [
    "a Gemini video modality",
    GEMINI,
    gemini({ generationConfig: { responseModalities: ["VIDEO"] } }),
    AUDIO_OUT,
  ],
  [
    "a Gemini modality by number",
    GEMINI,
    gemini({ generationConfig: { responseModalities: [3] } }),
    AUDIO_OUT,
  ],
  [
    "Gemini speech settings",
    GEMINI,
    gemini({ generationConfig: { speechConfig: speech } }),
    AUDIO_OUT,
  ],
  [
    "Gemini speech settings in snake case",
    GEMINI,
    gemini({ generationConfig: { speech_config: {} } }),
    AUDIO_OUT,
  ],
  [
    "a Gemini audio format",
    GEMINI,
    gemini({ generationConfig: { responseFormat: { audio: {} } } }),
    AUDIO_OUT,
  ],
  [
    "Gemini inline audio",
    GEMINI,
    { contents: [{ parts: [{ text: "t" }, inlineAudio] }] },
    AUDIO_IN,
  ],
  [
    "inline audio in a Gemini function response",
    GEMINI,
    geminiMedia({ functionResponse: { name: "f", parts: [inlineAudio] } }),
    AUDIO_IN,
  ],
  [
    "Gemini inline audio in other spellings",
    GEMINI,
    { Contents: [{ Parts: [{ inline_data: { mime_type: "Audio/MP3; rate=1", data: "AAAA" } }] }] },
    AUDIO_IN,
  ],
  [
    "a reasoning effort in an input item",
    RESPONSES,
    responses({
      input: [...messages, { type: "configuration_update", reasoning: { effort: "high" } }],
    }),
    EFFORT,
  ],
  [
    "a reasoning effort on a Messages message",
    MESSAGES,
    claude({ messages: [...messages, { ...system(), output_config: { effort: "max" } }] }),
    EFFORT,
  ],
  [
    "a reasoning effort on a Responses message",
    RESPONSES,
    responses({ input: [...messages, { ...system(), Output_Config: { effort: "max" } }] }),
    EFFORT,
  ],
];

const EPHEMERAL = { cache_control: { type: "ephemeral" } };
const WORDS =
  'use {"tools":[{"type":"web_search"}],"mcp_servers":[{}],"type":"configuration_update"}';

/** Bodies as Pi 1.12.0's own adapters build them (each form its model settings can turn on). */
const PI: readonly (readonly [string, string, unknown])[] = [
  [
    "Messages: tools, caching, thinking, images and tool results",
    MESSAGES,
    claude({
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "hi" },
            { type: "image", source: { type: "base64", media_type: "image/png", data: "iVBO" } },
          ],
        },
        {
          role: "assistant",
          content: [
            { type: "thinking", thinking: "t", signature: "s" },
            {
              type: "tool_use",
              id: "c",
              name: "lookup",
              input: { q: "x", tool: { definition: WEB } },
            },
          ],
        },
        {
          role: "user",
          content: [
            { type: "tool_result", tool_use_id: "c", content: "ok", is_error: false, ...EPHEMERAL },
          ],
        },
      ],
      stream: true,
      system: [{ type: "text", text: "You are Pi.", ...EPHEMERAL }],
      tools: [{ ...CLIENT_TOOL, eager_input_streaming: true, strict: true, ...EPHEMERAL }],
      thinking: { type: "enabled", budget_tokens: 1024, display: "summarized" },
      tool_choice: { type: "auto" },
      metadata: { user_id: "u" },
    }),
  ],
  [
    "Messages: tools changed in the conversation, a deferred placeholder",
    MESSAGES,
    claude({
      messages: [
        ...messages,
        system(
          { type: "text", text: "more" },
          { type: "tool_removal", tool: { type: "tool_reference", name: "read" } },
          { ...definition({ ...CLIENT_TOOL, eager_input_streaming: true }), ...EPHEMERAL },
        ),
      ],
      tools: [
        { ...CLIENT_TOOL, ...EPHEMERAL },
        { name: "__pi_deferred_placeholder__", input_schema: SCHEMA, defer_loading: true },
      ],
      thinking: { type: "adaptive", display: "summarized" },
      output_config: { effort: "high" },
    }),
  ],
  [
    "chat: function and grammar tools",
    CHAT,
    chat({
      messages: [
        { role: "system", content: "You are Pi." },
        { role: "user", content: [{ type: "image_url", image_url: { url: PNG } }] },
        {
          role: "assistant",
          content: null,
          tool_calls: [
            { id: "c", type: "function", function: { name: "lookup", arguments: "{}" } },
          ],
        },
        { role: "tool", content: "ok", tool_call_id: "c" },
      ],
      store: false,
      max_completion_tokens: 100,
      prompt_cache_key: "s1",
      prompt_cache_retention: "24h",
      tools: [
        {
          type: "custom",
          custom: {
            name: "patch",
            description: "P",
            format: { type: "grammar", grammar: { syntax: "lark", definition: 'start: "a"' } },
          },
        },
        { type: "function", function: { name: "bash", parameters: SCHEMA, strict: false } },
      ],
      tool_choice: "auto",
      reasoning_effort: "high",
    }),
  ],
  [
    "chat: tools added by a system message",
    CHAT,
    chat({ messages: [...messages, { role: "system", tools: [CHAT_FUNCTION] }], tools: [] }),
  ],
  [
    "Responses: function and grammar tools, reasoning",
    RESPONSES,
    responses({
      input: [
        { role: "developer", content: "You are Pi." },
        { role: "user", content: [{ type: "input_image", detail: "auto", image_url: PNG }] },
        { type: "reasoning", id: "rs", summary: [], encrypted_content: "e" },
        { type: "function_call", call_id: "c", name: "lookup", arguments: "{}" },
        { type: "function_call_output", call_id: "c", output: "ok" },
        { type: "custom_tool_call", call_id: "d", name: "patch", input: WORDS },
        { type: "custom_tool_call_output", call_id: "d", output: WORDS },
      ],
      stream: true,
      prompt_cache_key: "s1",
      prompt_cache_options: { ttl: "30m" },
      store: false,
      tools: [
        {
          type: "custom",
          name: "patch",
          format: { type: "grammar", syntax: "lark", definition: 'start: "a"' },
        },
        { ...FUNCTION, strict: false },
      ],
      reasoning: { effort: "high", summary: "auto" },
      include: ["reasoning.encrypted_content"],
    }),
  ],
  [
    "Responses: tools declared by input items",
    RESPONSES,
    responses({
      input: [{ type: "additional_tools", role: "developer", tools: [FUNCTION] }, ...messages],
    }),
  ],
  [
    "Responses: tools loaded by the client's tool search",
    RESPONSES,
    responses({
      input: [
        ...messages,
        {
          type: "tool_search_call",
          call_id: "c",
          execution: "client",
          status: "completed",
          arguments: { query: "lookup", limit: 1 },
        },
        {
          type: "tool_search_output",
          call_id: "c",
          execution: "client",
          status: "completed",
          tools: [{ ...FUNCTION, defer_loading: true }],
        },
      ],
    }),
  ],
  [
    "Gemini: function declarations, thinking and images",
    GEMINI_STREAM,
    {
      contents: [
        {
          role: "user",
          parts: [{ text: "hi" }, { inlineData: { mimeType: "image/png", data: "iVBO" } }],
        },
        { role: "model", parts: [{ functionCall: { name: "lookup", args: { q: "x" } } }] },
        {
          role: "user",
          parts: [{ functionResponse: { name: "lookup", response: { output: "ok" } } }],
        },
      ],
      systemInstruction: { parts: [{ text: "You are Pi." }], role: "user" },
      tools: [{ functionDeclarations: [{ name: "lookup", parametersJsonSchema: SCHEMA }] }],
      toolConfig: { functionCallingConfig: { mode: "VALIDATED" } },
      generationConfig: {
        maxOutputTokens: 100,
        thinkingConfig: { includeThoughts: true, thinkingBudget: -1 },
      },
    },
  ],
];

const PASSED: typeof PI = [
  ...PI,
  [
    "Anthropic's schemas for tools the client runs",
    MESSAGES,
    claude({
      tools: [
        { type: "custom", ...CLIENT_TOOL, allowed_callers: ["direct"] },
        { type: "bash_20250124", name: "bash" },
        { type: "text_editor_20250728", name: "str_replace_based_edit_tool" },
        { type: "memory_20250818", name: "memory" },
        { type: null, ...CLIENT_TOOL, name: "web_search" },
      ],
      tool_choice: { type: "tool", name: "web_search" },
    }),
  ],
  [
    "a tool search the client runs, namespaces and allowed tools",
    RESPONSES,
    responses({
      tools: [
        { type: "tool_search", execution: "client", description: "d", parameters: SCHEMA },
        { type: "namespace", name: "n", tools: [FUNCTION] },
      ],
      tool_choice: {
        type: "allowed_tools",
        mode: "auto",
        tools: [{ type: "function", name: "lookup" }],
      },
    }),
  ],
  [
    "the allowed functions of a chat choice",
    CHAT,
    chat({
      tools: [CHAT_FUNCTION],
      tool_choice: {
        type: "allowed_tools",
        allowed_tools: {
          mode: "auto",
          tools: [{ type: "function", function: { name: "lookup" } }],
        },
      },
    }),
  ],
  [
    "snake case function declarations and unset members",
    GEMINI,
    gemini({ tools: [{ function_declarations: [{ name: "f" }], googleSearch: null }, {}] }),
  ],
  [
    "chat: inline images, files and audio, and a file id",
    CHAT,
    chat({
      messages: [
        user(
          { type: "image_url", image_url: { url: PNG, detail: "low" } },
          { type: "image_url", image_url: PNG },
          {
            type: "file",
            file: { filename: "a.pdf", file_data: "data:application/pdf;base64,AA==" },
          },
          { type: "file", file: { filename: "a.pdf", file_data: "JVBERi0x/+==" } },
          { type: "file", file: { file_id: "file-1", file_url: null } },
          { type: "input_audio", input_audio: { data: "UklGRg==", format: "wav" } },
        ),
      ],
    }),
  ],
  [
    "Responses: inline images and files, tool outputs included, and a file id",
    RESPONSES,
    responses({
      input: [
        user(
          { type: "input_image", image_url: PNG },
          { type: "input_image", file_id: "file-1", image_url: null },
          { type: "input_file", filename: "a.pdf", file_data: "data:application/pdf;base64,AA==" },
        ),
        {
          type: "function_call_output",
          call_id: "c",
          output: [
            { type: "input_text", text: ADDRESS },
            { type: "input_image", image_url: PNG },
          ],
        },
        {
          type: "computer_call_output",
          call_id: "d",
          output: { type: "computer_screenshot", image_url: PNG },
        },
      ],
      prompt: null,
      previous_response_id: null,
      conversation: null,
    }),
  ],
  [
    "Messages: inline sources, nested ones included, a file id and a search result",
    MESSAGES,
    claude({
      system: "Read https://files.example/a.png",
      messages: [
        user(
          { type: "document", source: { type: "text", media_type: "text/plain", data: ADDRESS } },
          { type: "document", source: { type: "file", file_id: "file_1" } },
          {
            type: "tool_result",
            tool_use_id: "c",
            content: [
              { type: "image", source: { type: "base64", media_type: "image/png", data: "iVBO" } },
              {
                type: "document",
                source: { type: "content", content: [{ type: "text", text: ADDRESS }] },
              },
              { type: "search_result", source: ADDRESS, title: "t", content: [] },
            ],
          },
        ),
      ],
    }),
  ],
  [
    "Gemini: inline images in a function response",
    GEMINI,
    geminiMedia({
      functionResponse: {
        name: "f",
        response: { fileData: { fileUri: ADDRESS } },
        parts: [{ inlineData: { mimeType: "image/png", data: "iVBO" } }],
      },
    }),
  ],
  [
    "addresses in text, tool arguments, outputs and schemas",
    RESPONSES,
    responses({
      input: [
        { role: "user", content: ADDRESS },
        user({ type: "input_text", text: `{"image_url":"${ADDRESS}"}` }),
        { type: "function_call", call_id: "c", name: "f", arguments: `{"url":"${ADDRESS}"}` },
        { type: "function_call_output", call_id: "c", output: ADDRESS },
      ],
      tools: [
        {
          ...FUNCTION,
          parameters: { type: "object", properties: { image_url: { default: ADDRESS } } },
        },
      ],
      metadata: { prompt: "p", file_url: ADDRESS },
    }),
  ],
  [
    "unset fields",
    CHAT,
    chat({
      web_search_options: null,
      mcp_servers: [],
      plugins: [],
      container: null,
      enable_search: false,
      audio: null,
      modalities: ["text"],
    }),
  ],
  [
    "the words in text, names, schemas, arguments and metadata",
    CHAT,
    chat({
      messages: [
        { role: "user", content: WORDS },
        { role: "user", content: [{ type: "text", text: WORDS }] },
      ],
      tools: [
        {
          type: "function",
          function: {
            name: "web_search",
            description: WORDS,
            parameters: {
              type: "object",
              properties: { type: { enum: ["web_search"] }, tools: WEB },
            },
          },
        },
      ],
      metadata: { mcp_servers: "x", type: "configuration_update" },
    }),
  ],
];

describe("tools and features on the sandbox model routes (KOBE-1179)", () => {
  it.each(REFUSED)("refuses %s before Bifrost", async (_name, path, body, code) => {
    setPrincipal(principal);
    const r = await send(path, body);
    expect(hits.map((h) => h.body)).toEqual([]);
    expect(r.status).toBe(400);
    expect(r.text).toContain(code);
    expect(records).toEqual([]);
  });

  it.each(PASSED)("forwards %s", async (_name, path, body) => {
    const sent = JSON.stringify(body);
    const r = await send(path, sent);
    expect(r.status, r.text).toBe(200);
    expect(hits.map((h) => h.body)).toEqual([sent]);
  });

  it("names image generation tools as image output", async () => {
    const r = await send(RESPONSES, responses({ tools: [WEB, { type: "image_generation" }] }));
    expect(r.status).toBe(400);
    expect(r.text).toContain("image_output_not_supported");
  });
});

describe("the tool scan", () => {
  const scan = (text: string, api: BodyApi) => topLevelModel(Buffer.from(text), api);

  it("judges one tool by its API's shape", () => {
    const typeless = '{"model":"m","tools":[{"name":"f"}]}';
    const providerTools = (api: BodyApi) => {
      const r = scan(typeless, api);
      return r.ok && r.providerTools;
    };
    expect(providerTools("messages")).toBe(false);
    expect(providerTools("chat")).toBe(true);
    expect(providerTools("responses")).toBe(true);
    expect(providerTools("gemini")).toBe(true);
  });

  it("refuses endless tool changes as malformed", () => {
    const deep = `${'[{"tool_changes":'.repeat(5_000)}[]${"}]".repeat(5_000)}`;
    expect(scan(`{"model":"m","messages":[{"content":${deep}}]}`, "messages")).toEqual({
      ok: false,
      reason: "not_json_object",
    });
  });
});
