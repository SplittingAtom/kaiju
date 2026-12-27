import { MODEL_PROVIDER_KINDS } from "@kaiju/db";
import {
  BUNDLED_MODEL_LOGOS,
  MODEL_LOGO_SOURCES,
  THINKING_CONTROLS,
  THINKING_LEVELS,
  THINKING_LOWEST,
} from "@kaiju/protocol";
import { chooseLogoSchema } from "../../../../routes/site-model-logos.js";
import {
  addCatalogSchema,
  addProviderSchema,
  updateCatalogSchema,
  priceSuggestionQuerySchema,
  updateProviderSchema,
} from "../../../../models/schemas.js";
import { named, untyped, type CatalogDetail } from "../../build.js";
import { arr, bool, dateTime, int, nullable, num, obj, oneOfStrings, str } from "../../json.js";

// --- Models ------------------------------------------------------------------------------------

const providerView = obj({
  id: str,
  kind: oneOfStrings(...MODEL_PROVIDER_KINDS),
  name: str,
  base_url: nullable(str),
  allow_private_network: bool,
  prompt_cache_auto_inject: bool,
  key_set: bool,
  key_revision: int,
  gateway_provider: str,
  created_at: dateTime,
  updated_at: dateTime,
});

const price = nullable(num);

const catalogView = obj({
  alias: str,
  provider_id: str,
  model: str,
  label: nullable(str),
  input_modalities: arr(str),
  max_output_tokens: nullable(int),
  context_window: nullable(int),
  reasoning: bool,
  thinking: obj({
    control: oneOfStrings(...THINKING_CONTROLS),
    allowed: bool,
    default: nullable(oneOfStrings(...THINKING_LEVELS)),
    max: nullable(oneOfStrings(...THINKING_LEVELS)),
    lowest: oneOfStrings(...THINKING_LOWEST),
  }),
  gateway_model: str,
  input_usd_per_mtok: price,
  output_usd_per_mtok: price,
  cache_read_usd_per_mtok: price,
  cache_write_usd_per_mtok: price,
  long_prompt: nullable(
    obj({
      threshold_tokens: int,
      input_usd_per_mtok: num,
      output_usd_per_mtok: num,
      cache_read_usd_per_mtok: price,
      cache_write_usd_per_mtok: price,
    }),
  ),
  created_at: dateTime,
  updated_at: dateTime,
});

/** KOBE-977: where price suggestions come from and whether "Refresh prices" can run. */
const priceListStatus = obj({
  kind: oneOfStrings("bundled", "refreshed"),
  fetched_at: dateTime,
  source: str,
  refresh: obj({
    available: bool,
    "reason?": oneOfStrings("no_egress_proxy", "host_not_allowed"),
  }),
});

const priceSuggestion = obj({
  provider: str,
  model: str,
  input_usd_per_mtok: price,
  output_usd_per_mtok: price,
  cache_read_usd_per_mtok: price,
  cache_write_usd_per_mtok: price,
  long_prompt: nullable(
    obj({
      threshold_tokens: int,
      input_usd_per_mtok: num,
      output_usd_per_mtok: num,
      cache_read_usd_per_mtok: price,
      cache_write_usd_per_mtok: price,
    }),
  ),
  context_window: nullable(int),
  max_output_tokens: nullable(int),
});

/** KOBE-892: the logo in effect and where it comes from (a bundled icon, an upload, or neither). */
const modelLogo = obj({
  source: oneOfStrings(...MODEL_LOGO_SOURCES),
  "icon?": oneOfStrings(...BUNDLED_MODEL_LOGOS.map((l) => l.id)),
  "url?": str,
});

const LogoEnvelope = untyped("ModelLogoEnvelope", obj({ logo: modelLogo }));

const Provider = untyped("SiteModelProviderEnvelope", obj({ provider: providerView }));

const CatalogModel = untyped("SiteCatalogModelEnvelope", obj({ model: catalogView }));

const ProviderModels = untyped(
  "SiteProviderModels",
  obj({
    provider_id: str,
    models: arr(str),
    image_models: arr(str),
    discovery: oneOfStrings("ok", "failed", "unknown"),
    detail: nullable(str),
    truncated: bool,
  }),
);

export const modelsDetails: Readonly<Record<string, CatalogDetail>> = {
  "get /v1/site/models": {
    response: untyped(
      "SiteModels",
      obj({
        providers: arr({ allOf: [providerView, obj({ logo: modelLogo })] }),
        catalog: arr({ allOf: [catalogView, obj({ logo: modelLogo })] }),
        gateway: obj({
          desired_version: int,
          synced_version: int,
          in_sync: bool,
          last_synced_at: nullable(dateTime),
          last_attempt_at: nullable(dateTime),
          last_error: nullable(str),
        }),
        configured: bool,
        token_defaults: obj({
          max_output_tokens: int,
          reasoning_max_output_tokens: int,
          context_window: int,
        }),
        price_list: priceListStatus,
      }),
    ),
  },

  "get /v1/site/models/price-suggestion": {
    query: priceSuggestionQuerySchema,
    response: untyped(
      "SiteModelPriceSuggestion",
      obj({
        suggestion: nullable(priceSuggestion),
        list: obj({ kind: oneOfStrings("bundled", "refreshed"), fetched_at: dateTime }),
      }),
    ),
    responseDescription:
      "Prices and limits models.dev lists for the model (null: none), to prefill the catalog " +
      "editor; nothing changes until the catalog entry is saved.",
    errors: ["400", "404"],
  },

  "post /v1/site/models/price-list/refresh": {
    body: null,
    response: untyped(
      "SiteModelPriceListRefreshed",
      obj({ providers: int, models: int, price_list: priceListStatus }),
    ),
    responseDescription:
      "Fetches models.dev through the egress proxy (audited `models.prices.refreshed`). " +
      "`price_host_not_allowed` (409) unless the Site egress ceiling allows models.dev; " +
      "`price_refresh_failed` or `price_refresh_unavailable` (503).",
    errors: ["409", "503"],
  },

  "put /v1/site/models/logos/{target}/{id}": {
    body: named("ChooseModelLogoBody", chooseLogoSchema),
    response: LogoEnvelope,
    responseDescription: "The logo in effect after the change.",
    errors: ["404"],
  },

  "delete /v1/site/models/logos/{target}/{id}": {
    body: null,
    response: LogoEnvelope,
    responseDescription: "The automatic logo now in effect.",
    errors: ["404"],
  },

  "put /v1/site/models/logos/{target}/{id}/file": {
    body: null,
    multipart: {
      file: { type: "string", format: "binary", description: "One PNG or SVG file part." },
    },
    response: LogoEnvelope,
    responseDescription:
      "Send multipart/form-data with one file part. `file_too_large` over 256 KiB, " +
      "`unsupported_type` other than PNG or SVG, `image_too_large` over 512 px a side, " +
      "`svg_refused` (with the reason) for an SVG that could run, load or link anything.",
    errors: ["404", "411", "413", "415", "422"],
  },

  "post /v1/site/models/catalog": {
    body: named("AddSiteCatalogModelBody", addCatalogSchema),
    status: 201,
    response: CatalogModel,
    errors: ["404", "409"],
  },

  "delete /v1/site/models/catalog/{alias}": { status: 204, errors: ["404"] },

  "patch /v1/site/models/catalog/{alias}": {
    body: named("UpdateSiteCatalogModelBody", updateCatalogSchema),
    response: CatalogModel,
    errors: ["404", "409"],
  },

  "post /v1/site/models/providers": {
    body: named("AddSiteModelProviderBody", addProviderSchema),
    status: 201,
    response: Provider,
    errors: ["409", "503"],
  },

  "delete /v1/site/models/providers/{id}": { status: 204, errors: ["404", "409"] },

  "patch /v1/site/models/providers/{id}": {
    body: named("UpdateSiteModelProviderBody", updateProviderSchema),
    response: Provider,
    errors: ["404", "503"],
  },

  "get /v1/site/models/providers/{id}/models": {
    response: ProviderModels,
    errors: ["404", "409", "503"],
  },

  "post /v1/site/models/providers/{id}/models/refresh": {
    body: null,
    response: ProviderModels,
    errors: ["404", "409", "429", "503"],
  },
};
