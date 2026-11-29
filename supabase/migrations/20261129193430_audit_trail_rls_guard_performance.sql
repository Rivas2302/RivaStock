-- Keep the audit trail's restrictive suspension check, but evaluate it once
-- per statement instead of once for every historical row. The permissive
-- owner policy guarantees that visible rows belong to auth.uid(), so checking
-- the caller's business status preserves the existing access semantics.
ALTER POLICY audit_events_select ON public.audit_events
  USING ((SELECT auth.uid()) = user_id);

ALTER POLICY suspension_read_guard ON public.audit_events
  USING ((SELECT public.suspension_business_read_allowed((SELECT auth.uid())::text)));
