# Image generation for members (KOBE-1078)

Status: **proposed.** Nothing here is decided: §15 lists the open decisions (IG-1..IG-14), each with
a recommendation, and the text below describes the recommended answers. Build tickets are in §16;
none is scheduled.

## 1. Problem

A member who asks for a picture ("a header image for this post", "three logo ideas") gets SVG, a
matplotlib drawing or a refusal. Many providers sell image models, and the Site's model gateway
(Bifrost) can already call them, but Kaiju has no route, price, budget or place for an image.

Goal: the agent can generate images with a model the Site chose. The member sees them in the
conversation, the file is in their workspace for further work, and every image is priced, budgeted,
limited and audited like any other model call. Provider keys stay out of the sandbox.

Origin: item 14 of `docs/reviews/component-usage-2026-12.md` ("needs a new shim route, image models
in the catalog with prices, budgets per image, and artifacts for the output"). The review read
Bifrost v2.6.0 and Pi 1.10.0. This spec was checked against today's pins, v2.9.2 and 1.12.0 (§3).

## 2. What exists today

- **Gateway routes** (`services/model-gateway/src/routes.ts`): sandboxes reach chat, Responses,
  models, Anthropic Messages and Gemini. `SERVER_CALL_ONLY` adds embeddings and
  `/v1/audio/transcriptions`, which a sandbox gets as 404. There is no image route.
- **Tokens:** a sandbox call carries a session token. A server call carries a single-use token
  naming its purpose, member, model and run (`packages/protocol/src/server-call.ts`,
  `gateway/auth.ts`). Only the server can sign one.
- **Dictation (KOBE-1070) is the closest precedent:** a server-only route, a Site setting naming one
  catalog model, `capability = 'transcription'` (fixed once added, refused in `team_models` by a
  trigger), a price per minute, `run_usage.audio_ms`, and the model added to every member's virtual
  key while the setting is on (`services/server/src/models/sync.ts`).
- **Prices** (`packages/db/src/schema/models.ts`): dollars per million tokens and per audio minute,
  with an append-only history (`model_prices`). Nothing is priced per image. The bundled models.dev
  snapshot keeps one input and one output price (`services/server/src/models/price-list.ts`), so it
  cannot suggest a price per image.
- **Budgets** (`services/model-gateway/src/budget-gate.ts`): dollar and token budgets for Site,
  Workspace and member. A call reserves its worst case before it is forwarded, across replicas; the
  reservation ends when its `run_usage` row lands. A 4xx costs nothing. A 5xx, or a call cut short,
  is charged its allowance (`gateway/forward.ts`, `usage/charge.ts`).
- **Artifacts** (`packages/protocol/src/artifacts.ts`) are text only: six kinds, at most 512 KiB,
  with the content in the tool input. They are not counted in the storage quota.
- **Files** (`packages/db/src/schema/files.ts`, `services/server/src/files/share.ts`) are binary:
  bytes in the thread's own object tree, type sniffed from the content, optional virus scan, quota
  check, `GET /v1/files/{id}/content` for the thread's readers. `share_file` copies a workspace file
  there and appends `file.shared`; its card offers a download and shows no preview.
- **Long tool calls:** Kaiju tools time out after 30 s, except where the tool polls a stored row, as
  `ask_user` does (`agent-questions/*`, `tools/ask-broker.ts`). Polls survive a dropped connection.
- **Policy** (`policy/evaluate.ts`, `policy/settings.ts`): Kaiju writes prompt in `ask-on-write`
  unless exempt, as artifacts are. Auto mode and scheduled runs never prompt: a non-read tool runs
  only under a Workspace allow rule and is otherwise denied (recorded for schedules).

**Text output only (KOBE-1178).** The gateway accepts text output on the sandbox model routes: a
request for image output gets `400 image_output_not_supported` before Bifrost
(`docs/design/bifrost-request-rewrite.md` §3). Images can therefore come only through the server-only
route this spec proposes, with its price and limits.

## 3. What the pinned versions support

**Bifrost v2.9.2** (source and docs at tag `transports/v2.9.2`):

- `POST /v1/images/generations` and `/v1/images/edits`, JSON or streaming, behind the same virtual
  keys as chat (`transports/bifrost-http/handlers/inference.go`).
- Of the provider kinds Kaiju offers, OpenAI and Gemini generate images. Anthropic and Ollama return
  "unsupported operation" (`core/providers/{anthropic,ollama}`). Kaiju's OpenAI-compatible providers
  use Bifrost's OpenAI base with no `allowed_requests`, so the call is forwarded; whether it works
  depends on that server.
- The answer has `data[]` with `b64_json` or `url`, and optional token usage. Imagen answers carry no
  usage (`core/providers/gemini/images.go`).
- **`n` is not reliable:** Bifrost drops it for Gemini's native image models, which return one image.
- **`response_format`** is passed to OpenAI unchanged. OpenAI's current SDK (its main branch, not a
  package Kaiju pins) marks it unsupported for GPT image models, which always return base64.
- A Gemini answer blocked with no content becomes HTTP 400, so today's rule charges nothing.

**Pi 1.12.0** (npm packages `pi-coding-agent` and `pi-ai`):

- Codemode scripts have `models.generateImages(model, {input}, {aspectRatio, size})`. It returns
  base64 blocks and runs at most four calls at once per script (`docs/codemode.md`).
- Three built-in image APIs exist: `openrouter-images` (`POST …/images`), `openrouter-chat-images`
  (chat completions with image output) and `pi-image` (`POST …/image`). **None calls
  `/v1/images/generations`.** An extension can register its own (`docs/custom-provider.md`), and
  extensions can generate images without codemode through `ctx.modelRegistry.generateImages()`.
- Pi prices image models by tokens; there is no price per image (`docs/models-configuration.md`).

**Not verified** (no provider was called): real sizes, latency and prices of any image model; whether
a provider bills a prompt it refused or a call that was cancelled; the exact error of each provider's
content filter; behaviour of any OpenAI-compatible image server; Bifrost's handling of a reply of
tens of MB. IG-B starts with a spike that answers these for one OpenAI and one Gemini model.

## 4. Ways to do it

|                          | A. Kaiju tool, server call (recommended) | B. Kaiju tool, sandbox call                                         | C. Pi codemode                                                                                                   |
| ------------------------ | ---------------------------------------- | ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Path                     | tool → server → gateway → Bifrost        | tool → gateway with the session token → Bifrost                     | script → `generateImages` → gateway → Bifrost                                                                    |
| Where the bytes land     | Kaiju storage first, then the workspace  | the sandbox, then `share_file`                                      | the script's memory, or a temp file through `image()`                                                            |
| Policy and approval      | one policy check per tool call           | one per tool call, but any sandbox code can call the route directly | the script is checked as `codemode` (risk read); an image call is not a tool call, so it has no check of its own |
| Limits per run and day   | the server counts before it spends       | only what the gateway can enforce                                   | as B                                                                                                             |
| Member stops, wire drops | a finished image is already stored       | lost unless shared                                                  | lost with the script                                                                                             |
| New work                 | purpose, route, table, tool, card        | sandbox route, tool, limits in the gateway                          | sandbox route, an image API extension, codemode itself (KOBE-1076), limits, storage                              |

**Recommendation: A** (IG-1). It reuses the dictation path, keeps the image route closed to sandboxes,
and is the only option where Kaiju itself decides, limits and stores each image. C's advantage is
scripts that make and filter many images, which is the case that most needs a limit.

**Relation to KOBE-1076 (codemode per agent):** this spec does not depend on it. If codemode is
turned on for an agent, `generate_image` is an ordinary tool that a script can call, and each nested
tool call still passes kaiju-policy (`kaiju-policy/handler.ts`). Codemode's own
`models.generateImages` stays without any usable model, because Kaiju declares none to Pi.

## 5. Member experience

The member asks in plain words; there is no new composer control. The `generate_image` call shows as
an **image card** with one tile per image:

| State             | What the member sees                                                                                                                                       |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| _Generating_      | A placeholder in the requested shape, "Generating image 1 of 2", elapsed time. **Stop** in the composer works as usual.                                    |
| _Ready_           | The image, "AI-generated" with the model's label, and **Open** (image viewer), **Download**, **Copy alt text**, **Open in workspace** (thread owner only). |
| _Partly ready_    | Finished tiles stay; a failed tile says why: "1 of 2 images could not be generated."                                                                       |
| _Refused_         | "The image model's provider refused this request under its content rules."                                                                                 |
| _Limit or budget_ | "You reached today's limit of 50 images" with the reset time, or the existing budget message.                                                              |
| _Failed_          | "The image model did not answer." and, when it applies, "This attempt may still count toward your budget."                                                 |
| _Stopped_         | "Stopped before this image was ready."                                                                                                                     |
| _Unavailable_     | "This image is no longer available." (deleted, or not readable by this viewer)                                                                             |

A details line shows the prompt sent and the cost, since the model often rewrites the member's words.
States come from the run's events, so a reload shows the same card. Readers of a shared conversation
see images as they see shared files, without **Open in workspace**. A fork copies entries, not files
(`threads/fork.ts`), so the original image needs access to the source conversation.

To change an image the member asks again and gets a new one: v1 has no editing (IG-12).

## 6. Agent contract

Tool `generate_image`, registry entry `source: "kaiju"`, `risk: "write"`, `scope: "kaiju"`. It is
offered only when the sandbox agent announces capability `image_generation` and the Site has it on.

```
{ "prompt": "A lighthouse at dusk, flat vector style",  // 1..4000 characters
  "alt": "Lighthouse on a cliff at dusk",               // required, 1..300, plain text
  "shape": "landscape",                                 // square (default) | landscape | portrait
  "count": 1,                                           // 1..4, default 1
  "name": "lighthouse" }                                // optional file stem
```

The agent cannot choose the model, quality, moderation level or output format: the Site sets the
first two, and Kaiju never sends the others. Result:

```
{ "status": "completed" | "partial" | "failed",
  "images": [
    { "index": 1, "status": "ready", "path": "images/lighthouse.png", "file_id": "…",
      "mime_type": "image/png", "width": 1536, "height": 1024 },
    { "index": 2, "status": "failed", "code": "content_refused" }
  ] }
{ "status": "declined", "reason": "unattended" | "limit" | "budget" | "disabled" }
```

Failure codes: `content_refused`, `rate_limited`, `timeout`, `provider_error`, `bad_image`,
`storage_full`, `storage_failed`, `interrupted`. The result holds no base64 and no provider text. An
agent whose model accepts images can `read` the path to check the picture; that costs input tokens,
so it is not automatic. `path` is null when the image is stored but the workspace copy failed.

Guidelines in the tool: use it only when the member wants a picture; use code for charts and
diagrams; one image unless asked for more; write real alt text; after `content_refused` do not
reword to get around the refusal; after `limit` or `budget` stop and tell the member.

## 7. Data flow

1. Pi calls the tool. kaiju-policy checks it and the extension validates the input.
2. The tool sends `image.create` → `ImageBroker` in the sandbox agent → the server. In one
   transaction the server locks thread and run, checks that the run is active and attended (§11), the
   limits (§9) and room in the storage quota, inserts one row per image, and appends
   `image.requested`. It is idempotent on run and tool call. It answers with an id or `declined`.
3. A server worker claims each row with a lease and makes **one gateway call per image**, so each has
   its own reservation, usage row and outcome. The call carries a server-call token of the new purpose
   `image_generation`, bound to the live run: `POST /v1/images/generations`, with a strict body
   (model, prompt, size, quality, `n: 1`).
4. The gateway checks the token and body, reserves the price of one image, forwards with the member's
   virtual key, and passes the reply through without holding it. While it streams, a scanner like
   `usage/json-scan.ts` counts `data[]` entries and reads the usage.
5. The server reads the reply up to a cap and accepts only base64. It **never fetches a URL** from a
   provider (that would be a server-side request to an address someone else chose). It checks type by
   signature (PNG, JPEG, WebP; never SVG) and dimensions, and runs the virus scan when that is on.
6. It stores the bytes unchanged in the thread's object tree and, in one transaction, inserts the
   `files` row, marks the image ready, audits it and appends `image.ready`. Then it saves a copy to
   the member's workspace under `images/`, adding ` (1)` to a name already taken.
7. The tool **polls** `image.poll` (held up to 25 s, as `ask.poll`) until every image is settled. The
   sandbox agent pulls the workspace before it returns the result, so `path` exists for the next tool.

**Interruptions.** Stop or run end aborts calls in flight; stored images stay. A dropped wire fails
one poll and the tool retries. If a server replica dies, a sweep marks images whose lease expired
`interrupted`. They are **never retried automatically**, because the provider may have charged.

`response_format: "b64_json"` is sent only to OpenAI-compatible providers, where the default may be a
URL, and left out for OpenAI and Gemini (§3).

## 8. Storage and retention

- **New team table `image_generations`** (IG-3) in `packages/db/src/tenancy/conversations.ts`:
  `team_id NOT NULL`, `ENABLE` + `FORCE ROW LEVEL SECURITY`, the `kobe.team_id` policy and a
  probe-suite fixture. Columns: `id, run_id, thread_id, user_id, tool_call_id, idx, model, prompt,
alt, shape, status, error_code, file_id, width, height, lease_until, created_at, finished_at`;
  unique on `(team_id, run_id, tool_call_id, idx)`; it cascades with run and thread.
- **Bytes are a `files` row** of the new kind `generated`, not an artifact (IG-2). Artifacts are text,
  capped at 512 KiB and carried in the tool input, and every artifact consumer switches on a text
  kind. Files already have binary storage, sniffing, scanning, export and a reader check. The route
  `GET /v1/files/{id}` filters on `kind = 'shared'` today and would accept `generated`.
- **Retention:** the thread copy, prompt and alt text go with the conversation (purge, legal hold,
  export and Workspace deletion already cover `files.blob_ref`). The workspace copy is an ordinary
  file and stays until the member deletes it, like any file an agent writes.
- **Quota:** as for shared files, the workspace copy counts and the thread copy does not
  (`uploads/quota.ts`). Room for the largest result is checked before spending; if storage still
  fills up meanwhile, the image fails with `storage_full` and the charge stands.
- Bytes are not re-encoded, so provenance data a provider embeds is kept.

## 9. Prices, budgets and limits

**Price.** `model_catalog` and `model_prices` get `usd_per_image`, and `run_usage` gets `images`. A
model with the new capability `image` **must** have a price per image (0 is allowed for a self-hosted
model), so image calls cannot slip past a dollar budget as unpriced (IG-4). It has no token prices:
one flat price at the quality the Site set, which the admin should enter for the largest shape. The
form says no price can be suggested. The price-history trigger, `PRICE_AT_CALL_SQL`,
`loadGatewayPrices` and `unpricedModels` all need to know the column. (`unpricedModels` tests only the
token price today, so its Site list appears to name per-minute transcription models too; IG-A fixes
both.)

**Budgets** (IG-5). No new budget type. Each image reserves its price on the Site, Workspace and
member dollar lines, and is refused before it is sent when it does not fit. Reported tokens are
recorded and count toward token budgets; some models report none, so token budgets alone do not cap
images. The daily count below does.

| What happened                                           | Images charged                | Shown as                             |
| ------------------------------------------------------- | ----------------------------- | ------------------------------------ |
| Refused by Kaiju (limit, budget, policy)                | 0                             | declined, or that image failed       |
| Provider answered 4xx, including a content refusal      | 0                             | failed                               |
| Provider answered 200 with no image                     | 0 (tokens recorded)           | failed                               |
| Provider answered 200 with an image                     | 1                             | ready                                |
| 200 with an image Kaiju cannot use or store             | 1                             | failed, "may still count"            |
| 5xx, timeout, Stop or lost connection after it was sent | 1, `usage_source = estimated` | failed or stopped, "may still count" |
| Two of three images worked                              | each on its own row           | partly ready                         |

This is the ledger's existing rule: what the provider may have billed is charged. Images already made
are kept when a budget runs out halfway; the remaining ones fail with the budget message.

**Limits** (IG-6), enforced by the server under a lock before spending:

| Limit                                        | Value                                                   |
| -------------------------------------------- | ------------------------------------------------------- |
| Images per call / per run                    | 4 / 12                                                  |
| Images per member per UTC day in a Workspace | Site setting, 1-500, default 50                         |
| At once per member / per server replica      | 2 / 4 (others wait their turn)                          |
| Time per image                               | 180 s, below the gateway's 300 s idle limit             |
| Size of an image                             | 20 MiB, at most 4096 px a side; reply read up to 28 MiB |

A 429 the gateway gives before forwarding is retried up to three times. Image calls get their own
limiter in the gateway: they take minutes, and today every server call of a Workspace shares eight
slots with titles and follow-ups (`server-call.ts`).

## 10. Permissions and admin controls

- **Site** (IG-7): Models tab, **Image generation**: off by default; choosing **On** needs one catalog
  model **Used for** image generation. Settings: model, quality, images per member per day. Turning
  it on or changing the model bumps the models config, so the sync adds it to virtual keys.
- **Workspace** (IG-8): on for every Workspace once the Site turns it on, on that Workspace's own
  budgets. A Workspace admin turns it off with a deny rule on `generate_image`.
- **Agent:** `tools.deny` (or a `tools.allow` list without it) removes the tool.
- **Approval** (IG-9): not prompted in `ask-on-write`, like artifacts: it writes only to the member's
  own conversation and workspace, within budgets and limits. Ask rules and `ask-all` still prompt.
- An image model is never in a model picker and never in `team_models` (same trigger as dictation).
  Its Site-only route and token purpose are the only way to call it.

## 11. Unattended runs

- **Schedules and Auto mode** (IG-10): the existing policy applies. `generate_image` is a write, so it
  is denied unless a Workspace allow rule lists it, and a scheduled run records the skipped action.
  With an allow rule it works, within the same limits.
- **Skill evals, agent scenarios and Orbit:** always `declined` / `unattended`. Eval spend has its own
  cap, which images would bypass as the kind `image_generation`, and results would not be repeatable.

## 12. Safety, content policy and secrets

- **Content rules are the provider's.** Kaiju adds no filter of its own and never lowers one: it does
  not send `moderation` or safety settings, and the agent cannot. A self-hosted model may have no
  filter, and the admin form says so (IG-11).
- **The prompt leaves for the image provider**, which may not be the provider of the conversation's
  chat model. The Site setting and the guide name this, since a Workspace may have picked its chat
  models for data reasons. No member name, email or id is sent.
- **Prompt injection:** a page the agent read could make it generate something offensive or waste
  budget. The prompt is on the card, limits bound the cost, and images are inert (`<img>` from a
  `data:` URL under the page's CSP, never SVG or HTML).
- Provider error text and rewritten prompts are untrusted; only Kaiju's codes reach member or agent.
- **Secrets:** the sandbox gets no key, no image route and no server-call token. The provider key is
  in Bifrost, the virtual key is opened in the gateway, and the token is minted by the server. A
  sandbox call to `/v1/images/generations` stays 404.

## 13. Audit, metrics and accessibility

- **Audit:** `image.generated` once per tool call: run, thread, model alias, shape, counts of ready,
  refused and failed images. Never the prompt, alt text or file name. Declines are throttled
  (`AuditThrottle`). Setting changes are `site.settings.updated`.
- **Usage:** `run_usage` kind `image_generation`, no sandbox, with the run, so Usage pages show image
  spend per member, agent and conversation, plus an image count.
- **Metrics:** `kaiju_images_total{status}` and a histogram of seconds per image. No model, team or
  member labels. Traces carry metadata only: the body is excluded from content capture, as audio is.
- **Alt text** is required from the agent and used as the `<img>` alt; the prompt is a separate text
  detail. The guide says alt text is written by AI and may be wrong.
- The card is a labelled group; each tile's buttons name their image ("Download image 2"). One polite
  announcement when all images settle ("2 images ready"), without moving focus. Placeholders reserve
  the shape, so nothing jumps; no pulsing under reduced motion. State is never shown by colour alone.

## 14. Docs, and what is out of scope

**Docs.** New `docs/guide/chat/generating-images.md` and `docs/guide/for-agents/generating-images.md`
(tool, results, limits, what to do on each code). Updates: `models.md` (cost), `admin/site-admin.md`
(setting, price), `admin/team-admin.md` (turning it off), `files/storage-limits.md`,
`reference/retention-and-deletion.md`, glossary, `docs/audit-log.md`, `docs/metrics.md`,
`docs/rate-limits.md`. One release note with the first member-visible PR.

**Out of scope for v1:** editing, reference images and masks; streaming previews; transparent
backgrounds; several image models or a member's choice of one; a separate image budget; video, audio
and SVG generation; bundling a local image model; a gallery of past images; Kaiju's own moderation or
watermark; Pi's `models.generateImages`; images made inside HTML artifacts or MCP Apps.

**Vision.** No conflict found with the product vision: Kaiju owns model access and budgets, and this
adds no dependency on another product.

## 15. Open decisions for Chris

1. **IG-1 Approach:** how does the agent generate an image? _Recommended: a Kaiju tool through the
   server and gateway._ Only there can Kaiju check, limit and store every image.
2. **IG-2 Output:** a `files` row or a new artifact kind? _Recommended: a file, plus a workspace
   copy._ Artifacts are text up to 512 KiB; files already handle binary, scanning and export.
3. **IG-3 Record:** keep a table of generations with prompt and alt text? _Recommended: yes, deleted
   with the conversation._ Polling, idempotency and daily limits need a stored row.
4. **IG-4 Price:** how is an image priced? _Recommended: one required flat price per image._ It is
   simple and predictable, and an unpriced model would bypass dollar budgets.
5. **IG-5 Budgets:** a separate image budget? _Recommended: no; existing dollar budgets plus a daily
   count._ One budget is easier to reason about, and the count covers token-only budgets.
6. **IG-6 Limits:** 4 per call, 12 per run, 50 per member per day (Site setting)? _Recommended: yes._
   Enough for real work, and a looping agent stops early.
7. **IG-7 Site control:** off by default, with one image model for the Site? _Recommended: yes._ It
   costs money and sends prompts to a provider, so an admin should choose it, as for dictation.
8. **IG-8 Workspaces:** on everywhere once the Site turns it on, or opt-in per Workspace?
   _Recommended: on, with a deny rule to turn it off._ Budgets already protect each Workspace.
9. **IG-9 Approval:** ask the member before each call? _Recommended: no in the default mode._ They
   just asked for the image, and limits bound the cost.
10. **IG-10 Unattended runs:** allow images in schedules and Auto mode? _Recommended: only with a
    Workspace allow rule; never in evals._ This is today's policy for writes.
11. **IG-11 Content policy:** rely on the provider's filter alone? _Recommended: yes, and say so to
    admins._ A second filter would be a product of its own.
12. **IG-12 Editing:** include editing and reference images in v1? _Recommended: no, next._ Sending
    members' pictures to a provider needs its own privacy decision.
13. **IG-13 Sandbox routes stay text only:** _Decided by Chris, 2026-12-31: yes,_ and built as
    KOBE-1178, ahead of the rest.
14. **IG-14 Timing:** when to build? _Recommended: keep it unscheduled._ The ticket is
    low priority, and nothing else depends on it.

## 16. Build tickets

IG-1..IG-14 are decisions; IG-A..IG-E are tickets. Order: IG-A → IG-B → IG-C → IG-D
and IG-E in parallel. The setting cannot be turned on before IG-D and IG-E have merged.

**IG-A. Catalog, price, usage and table** (migration first)

- Scope: `packages/db` (capability `image`, `usd_per_image` on catalog and history, `run_usage.images`,
  kind `image_generation`, file kind `generated`, `image_generations` with RLS), `packages/protocol`
  (tool schemas, events, frames, limits, registry entry), `unpricedModels`.
- ac-1: the table has `team_id NOT NULL`, ENABLE + FORCE RLS and the `kobe.team_id` policy; the
  cross-team probe suite is green with a fixture.
- ac-2: an image model without a price per image is refused by API and database; it cannot enter
  `team_models`, and its capability cannot change.
- ac-3: a usage row with one image costs exactly the price in effect; a later price change leaves it.
- ac-4: `unpricedModels` lists no model that has a per-image or per-minute price.
- Depends on: decisions IG-1..IG-6.

**IG-B. Gateway route and spike**

- Scope: a spike on one OpenAI and one Gemini model that settles §3's unverified points in the ledger;
  then the server-only route, body check, reservation, reply scanner and separate limiter.
- ac-1: the spike records size, latency, usage and the answer to a refused prompt for both models.
- ac-2: a sandbox gets 404 on the route; a token of another purpose, model or run is refused.
- ac-3: each row of §9's charging table that reaches the gateway has a test against the fake LLM.
- ac-4: two parallel calls cannot pass a dollar budget with room for one (DB test, two replicas).
- ac-5: a 28 MiB reply passes without the gateway holding it; no log or span has prompt or image.
- Depends on: IG-A.

**IG-C. Server service**

- Scope: `services/server/src/image-generation/*` (create, worker, poll, sweep, run end), gateway
  client, storage and workspace copy, Site settings, sync to virtual keys, audit, metrics.
- ac-1: create is idempotent on run and tool call; a replay generates nothing new.
- ac-2: every limit of §9 is enforced across replicas, with a DB test each.
- ac-3: one failure of three gives `partial`, two stored files and three outcomes.
- ac-4: Stop aborts calls in flight and keeps stored images; an expired lease ends `interrupted` with
  no second provider call.
- ac-5: a reply with a URL, SVG, wrong signature or oversized image is `bad_image`, and no request is
  made to the URL.
- ac-6: evals, scenarios and Orbit are declined; a schedule needs an allow rule.
- ac-7: purging the conversation deletes prompt, row and thread copy; export includes the image.
- Depends on: IG-B.

**IG-D. Tool in the sandbox agent**

- Scope: `kaiju-tools/generate-image-tool.ts`, `tools/image-broker.ts`, the capability, a workspace
  pull before the result, and the For agents page.
- ac-1: a real-Pi test generates an image and reads it from `path` in the next tool call.
- ac-2: a forced reconnect during generation still returns the result, with one provider call.
- ac-3: every status and code reaches the model with its guidance; no result holds base64.
- ac-4: no provider key, virtual key or server-call token is in the sandbox's environment or files.
- Depends on: IG-C.

**IG-E. Image card, admin settings and guide**

- Scope: `apps/web/components/chat/` card, Models tab (capability, price, setting), Usage label and
  count, guide pages and release note of §14.
- ac-1: every state of §5 renders live and after a reload; shared readers have no owner actions.
- ac-2: §13's accessibility holds in a Playwright spec (alt text, names, one announcement, no focus
  move, no layout shift, axe clean).
- ac-3: the setting cannot be turned on without a priced image model; changes are audited.
- ac-4: guide pages and the release note are in the same PR.
- Depends on: IG-C; released together with IG-D.
