import { sql } from "drizzle-orm";
import {
  check,
  customType,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { users } from "./auth.js";
import { modelCatalog, modelProviders } from "./models.js";

// Model and provider logo overrides (KOBE-892). Kaiju ships bundled icons and picks one
// automatically; a site admin may set, per provider or per catalog model, another bundled icon or
// an uploaded PNG or SVG. Site-wide (†) like the providers and the catalog: no team_id, no team
// RLS; the server lets only `site.models.manage` write. The limits mirror `MODEL_LOGO_MAX_BYTES`,
// `MODEL_LOGO_MAX_SIDE_PX` and `MODEL_LOGO_CONTENT_TYPES` in `@kaiju/protocol` (the server checks
// them first; these checks are the backstop). Removing the provider or the catalog model removes
// its override (cascade); a reset to automatic deletes the row.

const MAX_BYTES = 256 * 1024;
const MAX_SIDE_PX = 512;

const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => "bytea",
});

/**
 * One override per provider or catalog model: exactly one of `provider_id` and `alias`, and
 * either `bundled` (an icon id) or an uploaded file (`bytes` with its type, sha256 and size).
 */
export const modelLogos = pgTable(
  "model_logos",
  {
    id: uuid().primaryKey().defaultRandom(),
    providerId: text().references(() => modelProviders.id, { onDelete: "cascade" }),
    alias: text().references(() => modelCatalog.alias, { onDelete: "cascade" }),
    /** A bundled icon's id (`/model-logos/<id>.svg`); the server checks it against the set. */
    bundled: text(),
    bytes: bytea(),
    contentType: text(),
    sha256: text(),
    byteSize: integer(),
    width: integer(),
    height: integer(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    // Users are deactivated, never deleted (NO ACTION).
    updatedBy: uuid().references(() => users.id),
  },
  (t) => [
    uniqueIndex("model_logos_provider_unique").on(t.providerId),
    uniqueIndex("model_logos_alias_unique").on(t.alias),
    check("model_logos_target", sql`num_nonnulls(${t.providerId}, ${t.alias}) = 1`),
    check(
      "model_logos_kind",
      sql`CASE WHEN ${t.bundled} IS NOT NULL THEN num_nulls(${t.bytes}, ${t.contentType}, ${t.sha256}, ${t.byteSize}, ${t.width}, ${t.height}) = 6
        ELSE num_nonnulls(${t.bytes}, ${t.contentType}, ${t.sha256}, ${t.byteSize}) = 4 END`,
    ),
    check("model_logos_bundled", sql`${t.bundled} ~ '^[a-z0-9][a-z0-9-]{0,39}$'`),
    check("model_logos_sha256", sql`${t.sha256} ~ '^[0-9a-f]{64}$'`),
    check(
      "model_logos_size",
      sql`${t.byteSize} = octet_length(${t.bytes}) AND ${t.byteSize} > 0 AND ${t.byteSize} <= ${sql.raw(String(MAX_BYTES))}`,
    ),
    check(
      "model_logos_dimensions",
      sql`(${t.width} IS NULL OR ${t.width} BETWEEN 1 AND ${sql.raw(String(MAX_SIDE_PX))}) AND (${t.height} IS NULL OR ${t.height} BETWEEN 1 AND ${sql.raw(String(MAX_SIDE_PX))})`,
    ),
    check("model_logos_content_type", sql`${t.contentType} IN ('image/png', 'image/svg+xml')`),
  ],
);
