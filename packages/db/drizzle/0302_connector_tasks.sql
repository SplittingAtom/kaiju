CREATE TABLE "connector_tasks" (
	"team_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"thread_id" uuid,
	"run_id" uuid NOT NULL,
	"tool_call_id" text,
	"user_id" uuid NOT NULL,
	"connector_id" uuid NOT NULL,
	"tool" text NOT NULL,
	"pi_name" text NOT NULL,
	"task_id" text NOT NULL,
	"state" text NOT NULL,
	"status_message" text,
	"failure" text,
	"cancel_cause" text,
	"poll_interval_ms" integer NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"next_poll_at" timestamp with time zone NOT NULL,
	"poll_errors" integer DEFAULT 0 NOT NULL,
	"lease_token" uuid,
	"lease_until" timestamp with time zone,
	"resumed_run_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	CONSTRAINT "connector_tasks_team_id_id_pk" PRIMARY KEY("team_id","id"),
	CONSTRAINT "connector_tasks_upstream" UNIQUE("team_id","connector_id","task_id"),
	CONSTRAINT "connector_tasks_state" CHECK ("connector_tasks"."state" IN ('working', 'input_required', 'completed', 'failed', 'cancelling', 'cancelled', 'expired')),
	CONSTRAINT "connector_tasks_task_id" CHECK (char_length("connector_tasks"."task_id") BETWEEN 1 AND 256),
	CONSTRAINT "connector_tasks_message" CHECK ("connector_tasks"."status_message" IS NULL OR char_length("connector_tasks"."status_message") <= 500),
	CONSTRAINT "connector_tasks_failure" CHECK ("connector_tasks"."failure" IS NULL OR "connector_tasks"."failure" ~ '^[a-z_]{1,32}$'),
	CONSTRAINT "connector_tasks_cancel_cause" CHECK ("connector_tasks"."cancel_cause" IS NULL OR "connector_tasks"."cancel_cause" IN ('stopped', 'member', 'thread_deleted')),
	CONSTRAINT "connector_tasks_interval" CHECK ("connector_tasks"."poll_interval_ms" > 0),
	CONSTRAINT "connector_tasks_errors" CHECK ("connector_tasks"."poll_errors" >= 0)
);
--> statement-breakpoint
ALTER TABLE "connector_tasks" ADD CONSTRAINT "connector_tasks_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connector_tasks" ADD CONSTRAINT "connector_tasks_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connector_tasks" ADD CONSTRAINT "connector_tasks_connector_id_connectors_id_fk" FOREIGN KEY ("connector_id") REFERENCES "public"."connectors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "connector_tasks_thread_idx" ON "connector_tasks" USING btree ("team_id","thread_id");--> statement-breakpoint
CREATE INDEX "connector_tasks_run_idx" ON "connector_tasks" USING btree ("team_id","run_id");--> statement-breakpoint
CREATE INDEX "connector_tasks_due_idx" ON "connector_tasks" USING btree ("team_id","next_poll_at") WHERE "connector_tasks"."state" IN ('working', 'input_required', 'cancelling');