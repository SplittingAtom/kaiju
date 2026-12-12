CREATE TABLE "context_starter_cache" (
	"team_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"cache_key" text NOT NULL,
	"chips" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "context_starter_cache_team_id_user_id_cache_key_pk" PRIMARY KEY("team_id","user_id","cache_key"),
	CONSTRAINT "context_starter_cache_key" CHECK ("context_starter_cache"."cache_key" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "context_starter_cache_chips" CHECK (jsonb_typeof("context_starter_cache"."chips") = 'array' AND jsonb_array_length("context_starter_cache"."chips") BETWEEN 1 AND 4 AND octet_length("context_starter_cache"."chips"::text) <= 8192),
	CONSTRAINT "context_starter_cache_expiry" CHECK ("context_starter_cache"."expires_at" > "context_starter_cache"."created_at")
);
--> statement-breakpoint
CREATE TABLE "context_starter_member_prefs" (
	"team_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"hidden" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "context_starter_member_prefs_team_id_user_id_pk" PRIMARY KEY("team_id","user_id")
);
--> statement-breakpoint
ALTER TABLE "context_starter_cache" ADD CONSTRAINT "context_starter_cache_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "context_starter_cache" ADD CONSTRAINT "context_starter_cache_member_fk" FOREIGN KEY ("team_id","user_id") REFERENCES "public"."team_members"("team_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "context_starter_member_prefs" ADD CONSTRAINT "context_starter_member_prefs_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "context_starter_member_prefs" ADD CONSTRAINT "context_starter_member_prefs_member_fk" FOREIGN KEY ("team_id","user_id") REFERENCES "public"."team_members"("team_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "context_starter_cache_expires_idx" ON "context_starter_cache" USING btree ("team_id","expires_at");