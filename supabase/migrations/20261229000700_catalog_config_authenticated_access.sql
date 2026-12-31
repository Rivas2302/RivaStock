BEGIN;

-- Fresh installations can lack the Data API table grants. Existing owner and
-- suspension policies continue to govern every operation.
ALTER TABLE public.catalog_config ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.catalog_config TO authenticated;

COMMIT;
