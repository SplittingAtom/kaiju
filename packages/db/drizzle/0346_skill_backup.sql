CREATE TABLE "skill_backup" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"url" text NOT NULL,
	"token_sealed" text,
	"token_username" text,
	"token_hint" text,
	"public" boolean,
	"public_checked_at" timestamp with time zone,
	"public_ok_at" timestamp with time zone,
	"public_ok_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "skill_backup_singleton" CHECK ("skill_backup"."id" = 1),
	CONSTRAINT "skill_backup_url" CHECK ("skill_backup"."url" ~ '^https://' AND char_length("skill_backup"."url") <= 512),
	CONSTRAINT "skill_backup_token" CHECK (("skill_backup"."token_sealed" IS NULL) = ("skill_backup"."token_hint" IS NULL)
        AND ("skill_backup"."token_sealed" IS NULL) = ("skill_backup"."token_username" IS NULL)
        AND ("skill_backup"."token_sealed" IS NULL OR ("skill_backup"."token_sealed" ~ '^e1\.[A-Za-z0-9_.-]+$'
          AND char_length("skill_backup"."token_sealed") <= 16384))
        AND ("skill_backup"."token_hint" IS NULL OR char_length("skill_backup"."token_hint") <= 16)),
	CONSTRAINT "skill_backup_public" CHECK (("skill_backup"."public" IS NULL) = ("skill_backup"."public_checked_at" IS NULL)),
	CONSTRAINT "skill_backup_public_ok" CHECK (("skill_backup"."public_ok_at" IS NULL) = ("skill_backup"."public_ok_by" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "skill_backup" ADD CONSTRAINT "skill_backup_public_ok_by_users_id_fk" FOREIGN KEY ("public_ok_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;