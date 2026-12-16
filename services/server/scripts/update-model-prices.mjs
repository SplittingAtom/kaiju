#!/usr/bin/env node
// Refreshes the bundled model price list (KOBE-977, MP-3: once per release) from models.dev
// (MIT, see model-prices/LICENSE), reduced to prices and limits of the bundled providers by the
// same code the server uses. Run after `pnpm --filter @kaiju/server build`:
//   node services/server/scripts/update-model-prices.mjs [path/to/api.json]
// Without a path it downloads https://models.dev/api.json. Commit model-prices/models-dev.json.
import { readFile, writeFile } from "node:fs/promises";
import {
  BUNDLED_PROVIDERS,
  MODELS_DEV_URL,
  countPriced,
  reducePriceList,
} from "../dist/models/price-list.js";

const from = process.argv[2];
const raw = from
  ? JSON.parse(await readFile(from, "utf8"))
  : await (await fetch(MODELS_DEV_URL, { signal: AbortSignal.timeout(60_000) })).json();
const providers = reducePriceList(raw, BUNDLED_PROVIDERS);
const doc = { source: MODELS_DEV_URL, fetched_at: new Date().toISOString(), providers };
const out = new URL("../model-prices/models-dev.json", import.meta.url);
await writeFile(out, `${JSON.stringify(doc)}\n`);
const { providers: p, models } = countPriced(providers);
console.log(`model-prices/models-dev.json: ${p} providers, ${models} priced models`);
