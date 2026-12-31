-- New conversations enter AI control only when the owner explicitly enables global scope.
CREATE OR REPLACE FUNCTION public.omni_auto_new_conversation()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF NEW.control='human' AND NOT NEW.auto_paused AND EXISTS (
    SELECT 1 FROM omni_settings WHERE owner_uid=NEW.owner_uid AND suggestions_enabled AND auto_reply_enabled AND auto_scope_all
  ) THEN
    NEW.control := 'suggest';
    NEW.auto_scope_managed := true;
  END IF;
  RETURN NEW;
END $function$;
