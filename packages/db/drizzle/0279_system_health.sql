CREATE TABLE "system_health_latest" (
	"check_id" text PRIMARY KEY NOT NULL,
	"status" text NOT NULL,
	"label" text NOT NULL,
	"value" text,
	"reason" text,
	"checked_at" timestamp with time zone NOT NULL,
	"changed_at" timestamp with time zone NOT NULL,
	CONSTRAINT "system_health_latest_status" CHECK ("system_health_latest"."status" IN ('green', 'yellow', 'red', 'unknown')),
	CONSTRAINT "system_health_latest_check_id" CHECK ("system_health_latest"."check_id" ~ '^[a-z][a-z0-9_]{0,63}$')
);
--> statement-breakpoint
CREATE TABLE "system_health_transitions" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"check_id" text NOT NULL,
	"from_status" text,
	"to_status" text NOT NULL,
	"at" timestamp with time zone NOT NULL,
	CONSTRAINT "system_health_transitions_status" CHECK ("system_health_transitions"."to_status" IN ('green', 'yellow', 'red', 'unknown') AND ("system_health_transitions"."from_status" IS NULL OR "system_health_transitions"."from_status" IN ('green', 'yellow', 'red', 'unknown')))
);
--> statement-breakpoint
CREATE TABLE "system_job_runs" (
	"job" text PRIMARY KEY NOT NULL,
	"interval_s" integer NOT NULL,
	"last_started_at" timestamp with time zone,
	"last_succeeded_at" timestamp with time zone,
	"last_failed_at" timestamp with time zone,
	"failures_in_row" integer DEFAULT 0 NOT NULL,
	"last_error_class" text,
	CONSTRAINT "system_job_runs_job" CHECK ("system_job_runs"."job" ~ '^[a-z][a-z0-9-]{0,63}$'),
	CONSTRAINT "system_job_runs_interval" CHECK ("system_job_runs"."interval_s" > 0),
	CONSTRAINT "system_job_runs_failures" CHECK ("system_job_runs"."failures_in_row" >= 0),
	CONSTRAINT "system_job_runs_error_class" CHECK ("system_job_runs"."last_error_class" IS NULL OR "system_job_runs"."last_error_class" IN ('timeout', 'database', 'kubernetes', 'network', 'partial', 'other'))
);
--> statement-breakpoint
CREATE INDEX "system_health_transitions_check_at_idx" ON "system_health_transitions" USING btree ("check_id","at");--> statement-breakpoint
CREATE INDEX "system_health_transitions_at_idx" ON "system_health_transitions" USING btree ("at");