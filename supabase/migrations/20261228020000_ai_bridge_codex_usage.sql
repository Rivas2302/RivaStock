-- Stores the latest provider-reported Codex usage per linked device.
CREATE TABLE public.ai_bridge_codex_usage (
  device_id uuid PRIMARY KEY REFERENCES public.ai_bridge_devices(id) ON DELETE CASCADE,
  owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  report jsonb NOT NULL CHECK (jsonb_typeof(report) = 'object' AND octet_length(report::text) <= 4096),
  checked_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.ai_bridge_codex_usage ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ai_bridge_codex_usage FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.ai_bridge_codex_usage TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.ai_bridge_codex_usage TO service_role;
CREATE POLICY ai_bridge_codex_usage_owner_read ON public.ai_bridge_codex_usage
  FOR SELECT TO authenticated USING (
    owner_id = auth.uid() AND NOT EXISTS (
      SELECT 1 FROM public.collaborators WHERE user_uid = auth.uid() AND revoked_at IS NULL
    )
  );
NOTIFY pgrst, 'reload schema';
