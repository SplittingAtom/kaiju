ALTER TYPE "public"."skill_install_origin" ADD VALUE 'connector';--> statement-breakpoint
CREATE TABLE "connector_skill_syncs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"seq" bigserial NOT NULL,
	"connector_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"teams_done" integer DEFAULT 0 NOT NULL,
	"after_team_id" uuid,
	"installed" integer DEFAULT 0 NOT NULL,
	"removed" integer DEFAULT 0 NOT NULL,
	"opted_out" integer DEFAULT 0 NOT NULL,
	"name_conflicts" integer DEFAULT 0 NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone,
	"last_error" text,
	CONSTRAINT "connector_skill_syncs_seq_unique" UNIQUE("seq"),
	CONSTRAINT "connector_skill_syncs_reason" CHECK ("connector_skill_syncs"."reason" IN ('approved', 'refreshed', 'connector_removed', 'connector_changed')),
	CONSTRAINT "connector_skill_syncs_status" CHECK ("connector_skill_syncs"."status" IN ('queued', 'running', 'done', 'failed')),
	CONSTRAINT "connector_skill_syncs_times" CHECK (("connector_skill_syncs"."status" = 'queued') = ("connector_skill_syncs"."started_at" IS NULL)
        AND ("connector_skill_syncs"."status" IN ('done', 'failed')) = ("connector_skill_syncs"."finished_at" IS NOT NULL)),
	CONSTRAINT "connector_skill_syncs_counts" CHECK ("connector_skill_syncs"."teams_done" >= 0 AND "connector_skill_syncs"."installed" >= 0 AND "connector_skill_syncs"."removed" >= 0
        AND "connector_skill_syncs"."opted_out" >= 0 AND "connector_skill_syncs"."name_conflicts" >= 0 AND "connector_skill_syncs"."attempts" >= 0),
	CONSTRAINT "connector_skill_syncs_last_error" CHECK ("connector_skill_syncs"."last_error" IS NULL OR "connector_skill_syncs"."last_error" ~ '^[a-z0-9_]{1,64}$')
);
--> statement-breakpoint
CREATE INDEX "connector_skill_syncs_queue_idx" ON "connector_skill_syncs" USING btree ("status","seq");--> statement-breakpoint
ALTER TABLE "team_skill_installs" ADD CONSTRAINT "team_skill_installs_connector" CHECK ("team_skill_installs"."origin"::text <> 'connector' OR ("team_skill_installs"."access" = 'default_on' AND "team_skill_installs"."pin_mode" = 'latest'
        AND "team_skill_installs"."installed_by" IS NULL));