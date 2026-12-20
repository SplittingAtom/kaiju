CREATE TABLE "agent_scenario_results" (
	"team_id" uuid NOT NULL,
	"scenario_run_id" uuid NOT NULL,
	"scenario_id" uuid NOT NULL,
	"side" text NOT NULL,
	"state" text DEFAULT 'queued' NOT NULL,
	"takeovers" smallint DEFAULT 0 NOT NULL,
	"thread_id" uuid,
	"run_id" uuid,
	"deadline_at" timestamp with time zone,
	"tested" integer,
	"outcome" text,
	"reply" text,
	"tool_calls" jsonb,
	"verdict" text,
	"verdict_reason" text,
	"tokens_in" integer,
	"tokens_out" integer,
	"cost_usd" numeric(14, 6),
	"judge_cost_usd" numeric(14, 6),
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_scenario_results_team_id_scenario_run_id_scenario_id_side_pk" PRIMARY KEY("team_id","scenario_run_id","scenario_id","side"),
	CONSTRAINT "agent_scenario_results_side" CHECK ("agent_scenario_results"."side" IN ('draft', 'version')),
	CONSTRAINT "agent_scenario_results_state" CHECK ("agent_scenario_results"."state" IN ('queued', 'starting', 'running', 'collecting', 'done')),
	CONSTRAINT "agent_scenario_results_takeovers" CHECK ("agent_scenario_results"."takeovers" BETWEEN 0 AND 100),
	CONSTRAINT "agent_scenario_results_done" CHECK (("agent_scenario_results"."outcome" IS NOT NULL) = ("agent_scenario_results"."state" = 'done')
        AND ("agent_scenario_results"."finished_at" IS NOT NULL) = ("agent_scenario_results"."state" = 'done')
        AND ("agent_scenario_results"."outcome" IS NULL OR "agent_scenario_results"."outcome" IN ('completed', 'failed', 'timed_out', 'error'))),
	CONSTRAINT "agent_scenario_results_verdict" CHECK (("agent_scenario_results"."verdict" IS NULL OR "agent_scenario_results"."verdict" IN ('pass', 'fail'))
        AND ("agent_scenario_results"."verdict_reason" IS NULL OR char_length("agent_scenario_results"."verdict_reason") <= 1000)),
	CONSTRAINT "agent_scenario_results_reply" CHECK ("agent_scenario_results"."reply" IS NULL OR octet_length("agent_scenario_results"."reply") <= 8192),
	CONSTRAINT "agent_scenario_results_tool_calls" CHECK ("agent_scenario_results"."tool_calls" IS NULL OR (jsonb_typeof("agent_scenario_results"."tool_calls") = 'array'
        AND jsonb_array_length("agent_scenario_results"."tool_calls") <= 50)),
	CONSTRAINT "agent_scenario_results_numbers" CHECK (("agent_scenario_results"."tested" IS NULL OR "agent_scenario_results"."tested" > 0)
        AND ("agent_scenario_results"."tokens_in" IS NULL OR "agent_scenario_results"."tokens_in" >= 0)
        AND ("agent_scenario_results"."tokens_out" IS NULL OR "agent_scenario_results"."tokens_out" >= 0)
        AND ("agent_scenario_results"."cost_usd" IS NULL OR "agent_scenario_results"."cost_usd" >= 0)
        AND ("agent_scenario_results"."judge_cost_usd" IS NULL OR "agent_scenario_results"."judge_cost_usd" >= 0)),
	CONSTRAINT "agent_scenario_results_live" CHECK ("agent_scenario_results"."state" IN ('queued', 'done') OR "agent_scenario_results"."deadline_at" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "agent_scenario_runs" (
	"team_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"agent_scope" "agent_scope" NOT NULL,
	"agent_id" uuid NOT NULL,
	"requested_by" uuid NOT NULL,
	"draft_revision" integer,
	"compare_version" integer,
	"status" text DEFAULT 'queued' NOT NULL,
	"scenarios" jsonb NOT NULL,
	"estimate" jsonb NOT NULL,
	"models" jsonb NOT NULL,
	"judge_model" jsonb,
	"progress_total" integer NOT NULL,
	"progress_done" integer DEFAULT 0 NOT NULL,
	"totals" jsonb,
	"failure" jsonb,
	"cancel_requested_at" timestamp with time zone,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_scenario_runs_team_id_id_pk" PRIMARY KEY("team_id","id"),
	CONSTRAINT "agent_scenario_runs_sides" CHECK (("agent_scenario_runs"."draft_revision" IS NOT NULL OR "agent_scenario_runs"."compare_version" IS NOT NULL)
        AND ("agent_scenario_runs"."draft_revision" IS NULL OR "agent_scenario_runs"."draft_revision" > 0)
        AND ("agent_scenario_runs"."compare_version" IS NULL OR "agent_scenario_runs"."compare_version" > 0)),
	CONSTRAINT "agent_scenario_runs_status" CHECK ("agent_scenario_runs"."status" IN ('queued', 'running', 'completed', 'failed', 'cancelled', 'budget_stopped')),
	CONSTRAINT "agent_scenario_runs_json" CHECK (jsonb_typeof("agent_scenario_runs"."scenarios") = 'array'
        AND jsonb_array_length("agent_scenario_runs"."scenarios") BETWEEN 1 AND 25
        AND jsonb_typeof("agent_scenario_runs"."estimate") = 'object' AND jsonb_typeof("agent_scenario_runs"."models") = 'object'
        AND ("agent_scenario_runs"."judge_model" IS NULL OR jsonb_typeof("agent_scenario_runs"."judge_model") = 'object')
        AND ("agent_scenario_runs"."totals" IS NULL OR jsonb_typeof("agent_scenario_runs"."totals") = 'object')
        AND ("agent_scenario_runs"."failure" IS NULL OR jsonb_typeof("agent_scenario_runs"."failure") = 'object')),
	CONSTRAINT "agent_scenario_runs_progress" CHECK ("agent_scenario_runs"."progress_done" >= 0 AND "agent_scenario_runs"."progress_done" <= "agent_scenario_runs"."progress_total"
        AND "agent_scenario_runs"."progress_total" BETWEEN 1 AND 50),
	CONSTRAINT "agent_scenario_runs_outcome" CHECK (("agent_scenario_runs"."totals" IS NOT NULL) = ("agent_scenario_runs"."status" = 'completed')
        AND ("agent_scenario_runs"."failure" IS NOT NULL) = ("agent_scenario_runs"."status" IN ('failed', 'budget_stopped'))
        AND ("agent_scenario_runs"."finished_at" IS NOT NULL) = ("agent_scenario_runs"."status" IN ('completed', 'failed', 'cancelled', 'budget_stopped')))
);
--> statement-breakpoint
CREATE TABLE "site_agent_scenarios" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"agent_id" uuid NOT NULL,
	"title" text NOT NULL,
	"prompt" text NOT NULL,
	"expected" text,
	"position" integer DEFAULT 0 NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "site_agent_scenarios_id_pk" PRIMARY KEY("id"),
	CONSTRAINT "site_agent_scenarios_title" CHECK (char_length("site_agent_scenarios"."title") BETWEEN 1 AND 200),
	CONSTRAINT "site_agent_scenarios_prompt" CHECK (char_length("site_agent_scenarios"."prompt") BETWEEN 1 AND 8000),
	CONSTRAINT "site_agent_scenarios_expected" CHECK ("site_agent_scenarios"."expected" IS NULL OR char_length("site_agent_scenarios"."expected") BETWEEN 1 AND 2000),
	CONSTRAINT "site_agent_scenarios_position" CHECK ("site_agent_scenarios"."position" BETWEEN 0 AND 24)
);
--> statement-breakpoint
CREATE TABLE "team_agent_scenarios" (
	"team_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"agent_id" uuid NOT NULL,
	"title" text NOT NULL,
	"prompt" text NOT NULL,
	"expected" text,
	"position" integer DEFAULT 0 NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "team_agent_scenarios_team_id_id_pk" PRIMARY KEY("team_id","id"),
	CONSTRAINT "team_agent_scenarios_title" CHECK (char_length("team_agent_scenarios"."title") BETWEEN 1 AND 200),
	CONSTRAINT "team_agent_scenarios_prompt" CHECK (char_length("team_agent_scenarios"."prompt") BETWEEN 1 AND 8000),
	CONSTRAINT "team_agent_scenarios_expected" CHECK ("team_agent_scenarios"."expected" IS NULL OR char_length("team_agent_scenarios"."expected") BETWEEN 1 AND 2000),
	CONSTRAINT "team_agent_scenarios_position" CHECK ("team_agent_scenarios"."position" BETWEEN 0 AND 24)
);
--> statement-breakpoint
ALTER TABLE "threads" ADD COLUMN "agent_scenario_run_id" uuid;--> statement-breakpoint
ALTER TABLE "agent_scenario_results" ADD CONSTRAINT "agent_scenario_results_run_fk" FOREIGN KEY ("team_id","scenario_run_id") REFERENCES "public"."agent_scenario_runs"("team_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_scenario_runs" ADD CONSTRAINT "agent_scenario_runs_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_scenario_runs" ADD CONSTRAINT "agent_scenario_runs_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "site_agent_scenarios" ADD CONSTRAINT "site_agent_scenarios_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "site_agent_scenarios" ADD CONSTRAINT "site_agent_scenarios_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "site_agent_scenarios" ADD CONSTRAINT "site_agent_scenarios_agent_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."site_agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_agent_scenarios" ADD CONSTRAINT "team_agent_scenarios_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_agent_scenarios" ADD CONSTRAINT "team_agent_scenarios_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_agent_scenarios" ADD CONSTRAINT "team_agent_scenarios_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_agent_scenarios" ADD CONSTRAINT "team_agent_scenarios_agent_fk" FOREIGN KEY ("team_id","agent_id") REFERENCES "public"."team_agents"("team_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_scenario_results_open_idx" ON "agent_scenario_results" USING btree ("team_id","state") WHERE "agent_scenario_results"."state" <> 'done';--> statement-breakpoint
CREATE INDEX "agent_scenario_results_thread_idx" ON "agent_scenario_results" USING btree ("team_id","thread_id") WHERE "agent_scenario_results"."thread_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "agent_scenario_runs_agent_idx" ON "agent_scenario_runs" USING btree ("team_id","agent_scope","agent_id","started_at");--> statement-breakpoint
CREATE INDEX "agent_scenario_runs_open_idx" ON "agent_scenario_runs" USING btree ("team_id","started_at") WHERE "agent_scenario_runs"."status" IN ('queued', 'running');--> statement-breakpoint
CREATE INDEX "agent_scenario_runs_requester_idx" ON "agent_scenario_runs" USING btree ("team_id","requested_by");--> statement-breakpoint
CREATE INDEX "site_agent_scenarios_agent_idx" ON "site_agent_scenarios" USING btree ("agent_id","position");--> statement-breakpoint
CREATE INDEX "team_agent_scenarios_agent_idx" ON "team_agent_scenarios" USING btree ("team_id","agent_id","position");