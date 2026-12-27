-- Publish only inbox tables with RLS already enabled. Access remains governed
-- by the existing authenticated SELECT policies and grants.
BEGIN;
DO $$
DECLARE
  t text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    RAISE EXCEPTION 'supabase_realtime publication is missing';
  END IF;
  FOREACH t IN ARRAY ARRAY['omni_conversations','omni_messages','omni_notes','omni_suggestions','omni_outbox'] LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relname = t AND c.relrowsecurity AND c.relkind = 'r'
    ) THEN
      RAISE EXCEPTION 'Expected RLS-enabled table public.%', t;
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = t
    ) THEN
      EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', t);
    END IF;
  END LOOP;
END $$;
COMMIT;
