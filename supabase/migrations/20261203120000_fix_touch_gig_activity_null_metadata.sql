-- Fix public Q&A on gigs: `record "new" has no field "metadata"` (issue #605 / PRO-37).
--
-- touch_gig_activity() is attached to two tables:
--   * applications  - has a metadata JSONB column (spam hold flag lives there)
--   * gig_comments  - has no metadata column at all
--                        (supabase/migrations/20260201045017_gig_comments.sql)
--
-- The function read NEW.metadata directly, so every insert into gig_comments raised
-- `record "new" has no field "metadata"` from the trigger, before the row was stored.
-- The route handler turned that into HTTP 400 and the question was never published.
--
-- to_jsonb(NEW) is total, so the shared function is now safe on both tables while
-- keeping the "held spam applications are not activity" behaviour.

CREATE OR REPLACE FUNCTION public.touch_gig_activity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  -- Held spam applications are not activity on the gig.
  IF TG_TABLE_NAME = 'applications'
     AND (to_jsonb(NEW) -> 'metadata') ->> 'held' IS NOT NULL THEN
    RETURN NEW;
  END IF;
  UPDATE public.gigs SET last_activity_at = now() WHERE id = NEW.gig_id;
  RETURN NEW;
END;
$function$;
