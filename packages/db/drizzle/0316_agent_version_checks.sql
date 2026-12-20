CREATE TABLE "site_agent_version_checks" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"agent_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"status" text NOT NULL,
	"basis" text DEFAULT 'publish' NOT NULL,
	"eval_id" uuid,
	"eval_team_id" uuid,
	"score" integer,
	"min_score" integer,
	"widened" boolean DEFAULT false NOT NULL,
	"summary" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"override_by" uuid,
	"override_reason" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "site_agent_version_checks_id_pk" PRIMARY KEY("id"),
	CONSTRAINT "site_agent_version_checks_status" CHECK ("site_agent_version_checks"."status" IN ('passed', 'not_evaluated', 'overridden')),
	CONSTRAINT "site_agent_version_checks_basis" CHECK ("site_agent_version_checks"."basis" IN ('publish', 'rollback', 'assign', 'adopt')),
	CONSTRAINT "site_agent_version_checks_score" CHECK ("site_agent_version_checks"."score" IS NULL OR ("site_agent_version_checks"."score" >= 0 AND "site_agent_version_checks"."score" <= 100)),
	CONSTRAINT "site_agent_version_checks_min_score" CHECK ("site_agent_version_checks"."min_score" IS NULL OR ("site_agent_version_checks"."min_score" >= 0 AND "site_agent_version_checks"."min_score" <= 100)),
	CONSTRAINT "site_agent_version_checks_shape" CHECK (("site_agent_version_checks"."status" <> 'passed' OR ("site_agent_version_checks"."eval_id" IS NOT NULL AND "site_agent_version_checks"."score" IS NOT NULL AND "site_agent_version_checks"."min_score" IS NOT NULL))
        AND (("site_agent_version_checks"."status" = 'overridden') = ("site_agent_version_checks"."override_by" IS NOT NULL AND "site_agent_version_checks"."override_reason" IS NOT NULL))),
	CONSTRAINT "site_agent_version_checks_reason_len" CHECK ("site_agent_version_checks"."override_reason" IS NULL OR char_length("site_agent_version_checks"."override_reason") BETWEEN 1 AND 500),
	CONSTRAINT "site_agent_version_checks_summary_size" CHECK (octet_length("site_agent_version_checks"."summary"::text) <= 16384)
);
--> statement-breakpoint
CREATE TABLE "team_agent_version_checks" (
	"team_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"agent_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"status" text NOT NULL,
	"basis" text DEFAULT 'publish' NOT NULL,
	"eval_id" uuid,
	"eval_team_id" uuid,
	"score" integer,
	"min_score" integer,
	"widened" boolean DEFAULT false NOT NULL,
	"summary" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"override_by" uuid,
	"override_reason" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "team_agent_version_checks_team_id_id_pk" PRIMARY KEY("team_id","id"),
	CONSTRAINT "team_agent_version_checks_status" CHECK ("team_agent_version_checks"."status" IN ('passed', 'not_evaluated', 'overridden')),
	CONSTRAINT "team_agent_version_checks_basis" CHECK ("team_agent_version_checks"."basis" IN ('publish', 'rollback', 'assign', 'adopt')),
	CONSTRAINT "team_agent_version_checks_score" CHECK ("team_agent_version_checks"."score" IS NULL OR ("team_agent_version_checks"."score" >= 0 AND "team_agent_version_checks"."score" <= 100)),
	CONSTRAINT "team_agent_version_checks_min_score" CHECK ("team_agent_version_checks"."min_score" IS NULL OR ("team_agent_version_checks"."min_score" >= 0 AND "team_agent_version_checks"."min_score" <= 100)),
	CONSTRAINT "team_agent_version_checks_shape" CHECK (("team_agent_version_checks"."status" <> 'passed' OR ("team_agent_version_checks"."eval_id" IS NOT NULL AND "team_agent_version_checks"."score" IS NOT NULL AND "team_agent_version_checks"."min_score" IS NOT NULL))
        AND (("team_agent_version_checks"."status" = 'overridden') = ("team_agent_version_checks"."override_by" IS NOT NULL AND "team_agent_version_checks"."override_reason" IS NOT NULL))),
	CONSTRAINT "team_agent_version_checks_reason_len" CHECK ("team_agent_version_checks"."override_reason" IS NULL OR char_length("team_agent_version_checks"."override_reason") BETWEEN 1 AND 500),
	CONSTRAINT "team_agent_version_checks_summary_size" CHECK (octet_length("team_agent_version_checks"."summary"::text) <= 16384)
);
--> statement-breakpoint
ALTER TABLE "orbit_evals" ADD COLUMN "min_score" integer;--> statement-breakpoint
ALTER TABLE "orbit_evals" ADD COLUMN "widened" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "orbit_evals" ADD COLUMN "requested_for" text DEFAULT 'publish' NOT NULL;--> statement-breakpoint
ALTER TABLE "orbit_evals" ADD COLUMN "checks_version" integer;--> statement-breakpoint
ALTER TABLE "site_agent_version_checks" ADD CONSTRAINT "site_agent_version_checks_override_by_users_id_fk" FOREIGN KEY ("override_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "site_agent_version_checks" ADD CONSTRAINT "site_agent_version_checks_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "site_agent_version_checks" ADD CONSTRAINT "site_agent_version_checks_version_fk" FOREIGN KEY ("agent_id","version") REFERENCES "public"."site_agent_versions"("agent_id","version") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_agent_version_checks" ADD CONSTRAINT "team_agent_version_checks_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_agent_version_checks" ADD CONSTRAINT "team_agent_version_checks_override_by_users_id_fk" FOREIGN KEY ("override_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_agent_version_checks" ADD CONSTRAINT "team_agent_version_checks_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_agent_version_checks" ADD CONSTRAINT "team_agent_version_checks_version_fk" FOREIGN KEY ("team_id","agent_id","version") REFERENCES "public"."team_agent_versions"("team_id","agent_id","version") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "site_agent_version_checks_version_idx" ON "site_agent_version_checks" USING btree ("agent_id","version");--> statement-breakpoint
CREATE UNIQUE INDEX "site_agent_version_checks_publish" ON "site_agent_version_checks" USING btree ("agent_id","version") WHERE "site_agent_version_checks"."basis" IN ('publish', 'rollback', 'adopt');--> statement-breakpoint
CREATE INDEX "team_agent_version_checks_version_idx" ON "team_agent_version_checks" USING btree ("team_id","agent_id","version");--> statement-breakpoint
CREATE UNIQUE INDEX "team_agent_version_checks_publish" ON "team_agent_version_checks" USING btree ("team_id","agent_id","version") WHERE "team_agent_version_checks"."basis" IN ('publish', 'rollback', 'adopt');--> statement-breakpoint
ALTER TABLE "orbit_evals" ADD CONSTRAINT "orbit_evals_min_score" CHECK ("orbit_evals"."min_score" IS NULL OR ("orbit_evals"."min_score" >= 0 AND "orbit_evals"."min_score" <= 100));--> statement-breakpoint
ALTER TABLE "orbit_evals" ADD CONSTRAINT "orbit_evals_requested_for" CHECK ("orbit_evals"."requested_for" IN ('publish', 'assign', 'manual'));--> statement-breakpoint
ALTER TABLE "orbit_evals" ADD CONSTRAINT "orbit_evals_checks_version" CHECK (("orbit_evals"."requested_for" = 'assign') = ("orbit_evals"."checks_version" IS NOT NULL) AND ("orbit_evals"."checks_version" IS NULL OR "orbit_evals"."checks_version" > 0));