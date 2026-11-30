BEGIN;

REVOKE ALL ON FUNCTION public.record_catalog_order_analytics(uuid, uuid, text, text, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_catalog_analytics(date, date, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_catalog_analytics(date, date, text) TO authenticated;

COMMIT;
