CREATE TABLE "policy_answered_calls" (
	"team_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"tool_call_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "policy_answered_calls_team_id_run_id_tool_call_id_pk" PRIMARY KEY("team_id","run_id","tool_call_id"),
	CONSTRAINT "policy_answered_calls_tool_call_id" CHECK (char_length("policy_answered_calls"."tool_call_id") BETWEEN 1 AND 128)
);
--> statement-breakpoint
ALTER TABLE "policy_answered_calls" ADD CONSTRAINT "policy_answered_calls_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "policy_answered_calls" ADD CONSTRAINT "policy_answered_calls_run_fk" FOREIGN KEY ("team_id","run_id") REFERENCES "public"."runs"("team_id","id") ON DELETE cascade ON UPDATE no action;