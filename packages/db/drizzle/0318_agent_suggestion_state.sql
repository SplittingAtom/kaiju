CREATE TABLE "agent_suggestion_state" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"last_offered_at" timestamp with time zone,
	"opted_out_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agent_suggestion_state" ADD CONSTRAINT "agent_suggestion_state_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;