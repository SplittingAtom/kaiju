-- KOBE-1012 (MCP-1b): the MCP protocol each connector's server was last seen speaking, recorded by the
-- pinning probe and the refresh next to the pinned snapshot (era, negotiated version, the modern
-- era's server/discover result), and when a call asked for a re-probe because it found it stale.
-- Site-wide table (no team_id, no RLS change): see packages/db/src/tenancy/connectors.ts.
ALTER TABLE "connectors" ADD COLUMN "protocol_era" text;--> statement-breakpoint
ALTER TABLE "connectors" ADD COLUMN "protocol_version" text;--> statement-breakpoint
ALTER TABLE "connectors" ADD COLUMN "protocol_discover" jsonb;--> statement-breakpoint
ALTER TABLE "connectors" ADD COLUMN "protocol_recheck_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "connectors" ADD CONSTRAINT "connectors_protocol" CHECK (("connectors"."protocol_era" IS NULL AND "connectors"."protocol_version" IS NULL AND "connectors"."protocol_discover" IS NULL) OR ("connectors"."protocol_era" IN ('modern', 'legacy') AND "connectors"."protocol_version" IS NOT NULL AND "connectors"."protocol_version" ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' AND ("connectors"."protocol_discover" IS NULL OR ("connectors"."protocol_era" = 'modern' AND jsonb_typeof("connectors"."protocol_discover") = 'object' AND octet_length("connectors"."protocol_discover"::text) <= 32768))));
