import { describe, expect, it } from "vitest";
import { topLevelModel } from "./body-model.js";
import {
  base,
  bearer,
  hits,
  principal,
  records,
  setPrincipal,
  useGatewayHarness,
} from "./testing/gateway-harness.js";

/** KOBE-1178: the sandbox model routes answer with text; a request for image output is refused. */
useGatewayHarness();

const RESPONSES = "/v1/responses";
const CHAT = "/v1/chat/completions";
const MESSAGES = "/anthropic/v1/messages";
const GEMINI = "/genai/v1beta/models/gemini/g:generateContent";
const GEMINI_STREAM = "/genai/v1beta/models/gemini/g:streamGenerateContent";

const TOOL = { type: "image_generation" };
const FUNCTION = { type: "function", name: "lookup", parameters: { type: "object" } };
const messages = [{ role: "user", content: "hi" }];
const contents = [{ role: "user", parts: [{ text: "hi" }] }];
const responses = (over: object) => ({ model: "openai/m", input: "hi", ...over });
const chat = (over: object) => ({ model: "openai/m", messages, ...over });
const gemini = (generationConfig: object) => ({ contents, generationConfig });

/** Sends a body's exact bytes (a string is raw JSON: repeated keys, escapes). */
async function send(path: string, body: unknown): Promise<{ status: number; text: string }> {
  const res = await fetch(`${base}${path}`, {
    method: "POST",
    headers: { ...bearer(), "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  return { status: res.status, text: await res.text() };
}

const REFUSED: readonly (readonly [string, string, unknown])[] = [
  ["a Responses tool", RESPONSES, responses({ tools: [FUNCTION, TOOL] })],
  [
    "a tool in a namespace",
    RESPONSES,
    responses({ tools: [{ type: "namespace", tools: [TOOL] }] }),
  ],
  [
    "a tool declared by an input item",
    RESPONSES,
    responses({ input: [{ type: "additional_tools", role: "developer", tools: [TOOL] }] }),
  ],
  [
    "a tool in a tool search result",
    RESPONSES,
    responses({
      input: [...messages, { type: "tool_search_output", call_id: "c", tools: [TOOL] }],
    }),
  ],
  ["a tool choice", RESPONSES, responses({ tool_choice: TOOL })],
  [
    "an allowed tool of a tool choice",
    RESPONSES,
    responses({ tool_choice: { type: "allowed_tools", mode: "required", tools: [TOOL] } }),
  ],
  [
    "a vendor-prefixed tool",
    RESPONSES,
    responses({ tools: [{ type: "openrouter:image_generation" }] }),
  ],
  [
    "keys and value in another case",
    RESPONSES,
    responses({ TOOLS: [{ Type: "IMAGE_GENERATION" }] }),
  ],
  [
    "escaped key and value",
    RESPONSES,
    '{"model":"openai/m","input":"hi","t\\u006fols":[{"typ\\u0065":"image\\u005fgeneration"}]}',
  ],
  [
    "a repeated tools key, first",
    RESPONSES,
    '{"model":"openai/m","input":"hi","tools":[{"type":"image_generation"}],"tools":[]}',
  ],
  [
    "a repeated tools key, last",
    RESPONSES,
    '{"model":"openai/m","input":"hi","tools":[],"Tools":[{"type":"image_generation"}]}',
  ],
  [
    "a repeated type key",
    RESPONSES,
    '{"model":"openai/m","input":"hi","tools":[{"type":"image_generation","type":"function"}]}',
  ],
  ["chat modalities", CHAT, chat({ modalities: ["text", "image"] })],
  ["chat modalities, streaming", CHAT, chat({ stream: true, modalities: ["image"] })],
  ["chat modalities in another case", CHAT, chat({ Modalities: ["IMAGE"] })],
  [
    "repeated chat modalities",
    CHAT,
    '{"model":"openai/m","messages":[],"modalities":["im\\u0061ge"],"modalities":["text"]}',
  ],
  ["a chat tool", CHAT, chat({ tools: [TOOL], reasoning: { mode: "pro" } })],
  ["a chat response format", CHAT, chat({ response_format: { type: "image" } })],
  ["a Messages tool", MESSAGES, chat({ max_tokens: 10, tools: [{ ...TOOL, name: "t" }] })],
  ["a Gemini modality", GEMINI, gemini({ responseModalities: ["TEXT", "IMAGE"] })],
  ["a Gemini modality, streaming", GEMINI_STREAM, gemini({ responseModalities: ["IMAGE"] })],
  [
    "a Gemini modality in snake case",
    GEMINI,
    { contents, generation_config: { response_modalities: ["IMAGE"] } },
  ],
  [
    "a Gemini modality in another case",
    GEMINI,
    { contents, GenerationConfig: { RESPONSEMODALITIES: ["image"] } },
  ],
  [
    "repeated Gemini configs",
    GEMINI,
    '{"generationConfig":{"responseModalities":["IMAGE"]},"generationConfig":{"topK":1}}',
  ],
  ["a Gemini image config", GEMINI, gemini({ imageConfig: { aspectRatio: "1:1" } })],
  ["a Gemini image config in snake case", GEMINI, gemini({ image_config: {} })],
  ["a Gemini image format", GEMINI, gemini({ responseFormat: { image: { delivery: "INLINE" } } })],
  [
    "an image model on the Gemini route",
    "/genai/v1beta/models/gemini/Imagen-4:generateContent",
    { contents },
  ],
];

const WORDS =
  'use {"tools":[{"type":"image_generation"}],"modalities":["image"]}, responseModalities IMAGE';
const PNG = "data:image/png;base64,iVBORw0KGgo=";
const PASSED: readonly (readonly [string, string, unknown])[] = [
  ["the words in a chat message", CHAT, chat({ messages: [{ role: "user", content: WORDS }] })],
  [
    "the words in tool names, descriptions, schemas and arguments",
    CHAT,
    chat({
      messages: [
        ...messages,
        {
          role: "assistant",
          tool_calls: [
            { id: "1", type: "function", function: { name: "image_generation", arguments: WORDS } },
          ],
        },
        { role: "tool", tool_call_id: "1", content: WORDS },
      ],
      tools: [
        {
          type: "function",
          function: {
            name: "image_generation",
            description: WORDS,
            parameters: {
              type: "object",
              properties: {
                type: { enum: ["image_generation"] },
                modalities: { default: ["image"] },
              },
            },
          },
        },
      ],
      tool_choice: { type: "function", function: { name: "image_generation" } },
      metadata: { modalities: ["image"], tools: [TOOL] },
    }),
  ],
  [
    "chat image input",
    CHAT,
    chat({
      messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: PNG } }] }],
    }),
  ],
  ["chat text modality", CHAT, chat({ modalities: ["text"] })],
  ["chat null modalities", CHAT, chat({ modalities: null, tools: null, tool_choice: "auto" })],
  [
    "a chat JSON schema format",
    CHAT,
    chat({
      response_format: {
        type: "json_schema",
        json_schema: { name: "image", schema: { type: "image" } },
      },
    }),
  ],
  [
    "Responses tools, image input and tool results",
    RESPONSES,
    responses({
      instructions: WORDS,
      input: [
        {
          role: "user",
          content: [
            { type: "input_text", text: WORDS },
            { type: "input_image", image_url: PNG },
          ],
        },
        { type: "function_call", call_id: "1", name: "image_generation", arguments: WORDS },
        {
          type: "function_call_output",
          call_id: "1",
          output: [{ type: "input_image", image_url: PNG }],
        },
        { type: "tool_search_output", call_id: "2", tools: [FUNCTION] },
      ],
      tools: [
        { ...FUNCTION, name: "image_generation", description: WORDS },
        { type: "namespace", name: "image_gen", tools: [FUNCTION] },
      ],
      tool_choice: { type: "function", name: "image_generation" },
    }),
  ],
  [
    "Messages tools, image input and tool input",
    MESSAGES,
    {
      model: "openai/m",
      max_tokens: 10,
      system: WORDS,
      messages: [
        {
          role: "user",
          content: [
            { type: "image", source: { type: "base64", media_type: "image/png", data: "iVBO" } },
          ],
        },
        {
          role: "assistant",
          content: [{ type: "tool_use", id: "1", name: "t", input: { tools: [TOOL] } }],
        },
      ],
      tools: [{ name: "image_generation", description: WORDS, input_schema: { type: "object" } }],
    },
  ],
  [
    "Gemini tools, image input and text modality",
    GEMINI,
    {
      contents: [
        {
          role: "user",
          parts: [{ text: WORDS }, { inlineData: { mimeType: "image/png", data: "iVBO" } }],
        },
      ],
      tools: [{ functionDeclarations: [{ name: "image_generation", description: WORDS }] }],
      generationConfig: {
        responseModalities: ["TEXT"],
        imageConfig: null,
        responseFormat: { text: { mimeType: "TEXT_PLAIN" } },
        responseSchema: { type: "OBJECT", properties: { image: { type: "STRING" } } },
      },
    },
  ],
  [
    "unusual spacing",
    CHAT,
    ' { "messages" : [ ] ,\n "tools" : [ ] , "tool_choice" : { } , "model" : "openai/m" } ',
  ],
];

describe("image output on the sandbox model routes (KOBE-1178)", () => {
  it.each(REFUSED)("refuses %s before Bifrost", async (_name, path, body) => {
    setPrincipal({ ...principal, enabledModels: [...principal.enabledModels, "gemini/Imagen-4"] });
    const r = await send(path, body);
    expect(hits.map((h) => h.body)).toEqual([]);
    expect(r.status).toBe(400);
    expect(r.text).toContain("image_output_not_supported");
    expect(records).toEqual([]);
  });

  it.each(PASSED)("forwards %s byte for byte", async (_name, path, body) => {
    const sent = typeof body === "string" ? body : JSON.stringify(body);
    const r = await send(path, sent);
    expect(r.status, r.text).toBe(200);
    expect(hits.map((h) => h.body)).toEqual([sent]);
  });

  it("answers in the shape each API's SDK reads", async () => {
    const code = async (path: string, body: unknown) =>
      JSON.parse((await send(path, body)).text).error;
    expect(await code(CHAT, chat({ modalities: ["image"] }))).toMatchObject({
      code: "image_output_not_supported",
    });
    expect(await code(MESSAGES, chat({ tools: [TOOL] }))).toMatchObject({
      type: "image_output_not_supported",
    });
    expect(await code(GEMINI, gemini({ responseModalities: ["IMAGE"] }))).toMatchObject({
      status: "INVALID_ARGUMENT",
      details: [{ reason: "image_output_not_supported" }],
    });
  });
});

describe("the image output scan", () => {
  const scan = (text: string) => topLevelModel(Buffer.from(text), "responses");

  it("reads keys as Bifrost's decoder folds them", () => {
    // The long s folds to `s` in Go's case-insensitive key match.
    expect(scan('{"model":"m","tool\u017f":[{"type":"image_generation"}]}')).toMatchObject({
      imageOutput: true,
    });
    expect(scan('{"model":"m","toolset":[{"type":"image_generation"}]}')).toMatchObject({
      imageOutput: false,
    });
  });

  it("keeps the other request facts of a body with tools, input and a config", () => {
    const body = {
      tools: [FUNCTION],
      input: [1, "a", { role: "user", tools: null }],
      generationConfig: { candidateCount: 2, maxOutputTokens: 7 },
      stream: true,
      model: "m",
    };
    expect(scan(JSON.stringify(body))).toEqual({
      ok: true,
      model: "m",
      stream: true,
      background: false,
      maxOutputTokens: 7,
      choices: 2,
      fallbacks: false,
      imageOutput: false,
      providerTools: false,
      audioOutput: false,
      audioInput: false,
      reasoningUpdate: false,
      cachedContent: false,
      remoteInput: false,
      storedReference: false,
      otherTier: false,
      longCache: false,
    });
  });

  it("refuses broken lists and endless nesting as malformed", () => {
    const deep = `${'{"tools":['.repeat(5_000)}${"]}".repeat(5_000)}`;
    for (const tools of ["[1,]", "[1 2]", "[", '[{"type"}]', `[${deep}]`]) {
      expect(scan(`{"model":"m","tools":${tools}}`), tools.slice(0, 20)).toEqual({
        ok: false,
        reason: "not_json_object",
      });
    }
  });
});
