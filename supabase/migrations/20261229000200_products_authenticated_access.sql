BEGIN;

-- Fresh Supabase installations may omit default Data API grants. Product access
-- is still restricted by the existing tenant policies and write triggers.
ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.products TO authenticated;

COMMIT;
