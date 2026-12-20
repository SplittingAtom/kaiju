CREATE TABLE "mcp_elicitations" (
	"team_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"thread_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"sandbox_id" text NOT NULL,
	"connector_id" uuid NOT NULL,
	"tool_call_id" text NOT NULL,
	"tool" text NOT NULL,
	"mode" text NOT NULL,
	"request" jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"answered_by" text,
	"reason" text,
	"decided_by" uuid,
	"content" jsonb,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"answered_at" timestamp with time zone,
	"delivered_at" timestamp with time zone,
	CONSTRAINT "mcp_elicitations_team_id_id_pk" PRIMARY KEY("team_id","id"),
	CONSTRAINT "mcp_elicitations_mode" CHECK ("mcp_elicitations"."mode" IN ('form', 'url')),
	CONSTRAINT "mcp_elicitations_status" CHECK ("mcp_elicitations"."status" IN ('pending', 'accepted', 'declined', 'cancelled')),
	CONSTRAINT "mcp_elicitations_answered_by" CHECK ("mcp_elicitations"."answered_by" IS NULL OR "mcp_elicitations"."answered_by" IN ('member', 'timeout', 'run_ended', 'kaiju', 'rule')),
	CONSTRAINT "mcp_elicitations_answered" CHECK (("mcp_elicitations"."status" = 'pending') = ("mcp_elicitations"."answered_at" IS NULL AND "mcp_elicitations"."answered_by" IS NULL)),
	CONSTRAINT "mcp_elicitations_decided_by" CHECK (("mcp_elicitations"."answered_by" = 'member') = ("mcp_elicitations"."decided_by" IS NOT NULL)),
	CONSTRAINT "mcp_elicitations_content" CHECK ("mcp_elicitations"."content" IS NULL OR ("mcp_elicitations"."status" = 'accepted' AND jsonb_typeof("mcp_elicitations"."content") = 'object')),
	CONSTRAINT "mcp_elicitations_tool_call_id" CHECK (char_length("mcp_elicitations"."tool_call_id") BETWEEN 1 AND 128),
	CONSTRAINT "mcp_elicitations_tool" CHECK (char_length("mcp_elicitations"."tool") BETWEEN 1 AND 256),
	CONSTRAINT "mcp_elicitations_request" CHECK (jsonb_typeof("mcp_elicitations"."request") = 'object')
);
--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_kind";--> statement-breakpoint
ALTER TABLE "connectors" ADD COLUMN "elicitation_enabled" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "elicitation_id" uuid;--> statement-breakpoint
ALTER TABLE "mcp_elicitations" ADD CONSTRAINT "mcp_elicitations_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_elicitations" ADD CONSTRAINT "mcp_elicitations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_elicitations" ADD CONSTRAINT "mcp_elicitations_connector_id_connectors_id_fk" FOREIGN KEY ("connector_id") REFERENCES "public"."connectors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_elicitations" ADD CONSTRAINT "mcp_elicitations_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_elicitations" ADD CONSTRAINT "mcp_elicitations_run_fk" FOREIGN KEY ("team_id","run_id") REFERENCES "public"."runs"("team_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_elicitations" ADD CONSTRAINT "mcp_elicitations_thread_fk" FOREIGN KEY ("team_id","thread_id") REFERENCES "public"."threads"("team_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "mcp_elicitations_run_idx" ON "mcp_elicitations" USING btree ("team_id","run_id");--> statement-breakpoint
CREATE INDEX "mcp_elicitations_thread_idx" ON "mcp_elicitations" USING btree ("team_id","thread_id");--> statement-breakpoint
CREATE INDEX "mcp_elicitations_connector_idx" ON "mcp_elicitations" USING btree ("connector_id");--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_elicitation_fk" FOREIGN KEY ("team_id","elicitation_id") REFERENCES "public"."mcp_elicitations"("team_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_elicitation" CHECK (("notifications"."kind" = 'connector.input.answered') = ("notifications"."elicitation_id" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_kind" CHECK ("notifications"."kind" IN ('schedule.run.succeeded', 'schedule.run.failed', 'schedule.run.interrupted', 'schedule.run.skipped_actions', 'schedule.paused', 'skill.member_add.blocked', 'skill.deprecated', 'skill.version.deprecated', 'skill.version.withdrawn', 'skill.version.revoked', 'skill.version.unrevoked', 'skill.version.site_published', 'team.member.added', 'team.site_admin.member_added', 'team.site_admin.member_role_changed', 'team.site_admin.member_removed', 'team.site_admin.member_taken_over', 'team.deletion.scheduled', 'team.deletion.reminder_week', 'team.deletion.reminder_day', 'team.deletion_cancelled', 'memory.scope.near_full', 'memory.review.reminder', 'memory.review.digest', 'memory.review.candidates_ready', 'memory.proposal.received', 'memory.proposal.accepted', 'memory.proposal.dismissed', 'memory.proposal.changes_requested', 'memory.proposal.expired', 'memory.suggestion.received', 'memory.suggestion.accepted', 'memory.suggestion.dismissed', 'memory.suggestion.expired', 'memory.suggestion.stale', 'memory.site_proposal.received', 'memory.site_proposal.confirmed', 'memory.site_proposal.changes_requested', 'memory.site_proposal.accepted', 'memory.site_proposal.dismissed', 'memory.site_proposal.expired', 'git.conversion.completed', 'git.conversion.failed', 'git.connection.token_expiring', 'connector.input.answered', 'mcp.task.failed', 'mcp.task.expired'));