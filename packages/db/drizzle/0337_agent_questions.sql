CREATE TABLE "agent_questions" (
	"team_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"thread_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"tool_call_id" text NOT NULL,
	"request" jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"answered_by" text,
	"reason" text,
	"decided_by" uuid,
	"answers" jsonb,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"answered_at" timestamp with time zone,
	"last_polled_at" timestamp with time zone,
	CONSTRAINT "agent_questions_team_id_id_pk" PRIMARY KEY("team_id","id"),
	CONSTRAINT "agent_questions_status" CHECK ("agent_questions"."status" IN ('pending', 'answered', 'skipped', 'timed_out', 'declined', 'replied', 'cancelled')),
	CONSTRAINT "agent_questions_answered_by" CHECK ("agent_questions"."answered_by" IS NULL OR "agent_questions"."answered_by" IN ('member', 'timeout', 'run_ended', 'kaiju')),
	CONSTRAINT "agent_questions_answered" CHECK (("agent_questions"."status" = 'pending') = ("agent_questions"."answered_at" IS NULL AND "agent_questions"."answered_by" IS NULL)),
	CONSTRAINT "agent_questions_decided_by" CHECK (("agent_questions"."answered_by" IS NOT DISTINCT FROM 'member') = ("agent_questions"."decided_by" IS NOT NULL)),
	CONSTRAINT "agent_questions_resolved_by" CHECK (CASE "agent_questions"."status"
        WHEN 'pending' THEN "agent_questions"."answered_by" IS NULL
        WHEN 'timed_out' THEN "agent_questions"."answered_by" IS NOT DISTINCT FROM 'timeout'
        WHEN 'declined' THEN "agent_questions"."answered_by" IS NOT DISTINCT FROM 'kaiju'
        WHEN 'cancelled' THEN "agent_questions"."answered_by" IS NOT DISTINCT FROM 'run_ended'
        ELSE "agent_questions"."answered_by" IS NOT DISTINCT FROM 'member' END),
	CONSTRAINT "agent_questions_reason" CHECK (("agent_questions"."status" = 'declined') = ("agent_questions"."reason" IS NOT NULL)),
	CONSTRAINT "agent_questions_answers" CHECK ("agent_questions"."answers" IS NULL OR ("agent_questions"."status" = 'answered' AND jsonb_typeof("agent_questions"."answers") = 'object')),
	CONSTRAINT "agent_questions_tool_call_id" CHECK (char_length("agent_questions"."tool_call_id") BETWEEN 1 AND 128),
	CONSTRAINT "agent_questions_request" CHECK (jsonb_typeof("agent_questions"."request") = 'object')
);
--> statement-breakpoint
ALTER TABLE "agent_questions" ADD CONSTRAINT "agent_questions_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_questions" ADD CONSTRAINT "agent_questions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_questions" ADD CONSTRAINT "agent_questions_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_questions" ADD CONSTRAINT "agent_questions_run_fk" FOREIGN KEY ("team_id","run_id") REFERENCES "public"."runs"("team_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_questions" ADD CONSTRAINT "agent_questions_thread_fk" FOREIGN KEY ("team_id","thread_id") REFERENCES "public"."threads"("team_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_questions_run_tool_call_uq" ON "agent_questions" USING btree ("team_id","run_id","tool_call_id");--> statement-breakpoint
CREATE INDEX "agent_questions_thread_idx" ON "agent_questions" USING btree ("team_id","thread_id");--> statement-breakpoint
CREATE UNIQUE INDEX "agent_questions_one_pending_uq" ON "agent_questions" USING btree ("team_id","run_id") WHERE "agent_questions"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "agent_questions_pending_idx" ON "agent_questions" USING btree ("team_id","expires_at") WHERE "agent_questions"."status" = 'pending';