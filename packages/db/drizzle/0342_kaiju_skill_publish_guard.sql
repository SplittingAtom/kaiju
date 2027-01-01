-- KOBE-1186: which skills are Kaiju's is no longer a list of names (0341 keeps only the first ones
-- reserved), so a new Kaiju skill needs no migration. Kaiju's versions are approved without a
-- reviewer, so the database still decides who may make a `kaiju` skill: only the code that
-- publishes Kaiju's own packages (services/server/src/skills/kaiju-seed.ts), which sets
-- `kaiju.skill_publish` for its own transaction (`set_config(..., true)`;
-- packages/db/src/skill-publish-setting.test.ts fails on any other setter). Without it no Catalog
-- skill is made Kaiju's, renamed while it is, or taken from Kaiju. AFTER, so the row's checks and
-- its unique name report first. Invoker rights, pinned search_path.
CREATE FUNCTION public.registry_skills_kaiju_publish()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
  IF current_setting('kaiju.skill_publish', true) IS NOT DISTINCT FROM 'on' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.publisher::text <> 'kaiju' THEN
      RETURN NEW;
    END IF;
  ELSIF (NEW.publisher::text <> 'kaiju' AND OLD.publisher::text <> 'kaiju')
     OR (NEW.publisher = OLD.publisher AND NEW.name = OLD.name) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'only Kaiju''s own packages make or rename a Kaiju skill'
    USING ERRCODE = '23514', CONSTRAINT = 'registry_skills_kaiju_publish';
END;
$function$;--> statement-breakpoint
CREATE TRIGGER "registry_skills_kaiju_publish" AFTER INSERT OR UPDATE OF "name", "publisher"
  ON "registry_skills"
  FOR EACH ROW EXECUTE FUNCTION public.registry_skills_kaiju_publish();
