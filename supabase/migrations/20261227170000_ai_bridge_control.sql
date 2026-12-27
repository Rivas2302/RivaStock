BEGIN;

CREATE TABLE public.ai_bridge_control (
  device_id uuid PRIMARY KEY REFERENCES public.ai_bridge_devices(id) ON DELETE CASCADE,
  user_id uuid NOT NULL,
  report jsonb NOT NULL DEFAULT '{}'::jsonb,
  reported_at timestamptz,
  command_id uuid,
  command_action text,
  command_value jsonb,
  command_pending boolean NOT NULL DEFAULT false,
  command_at timestamptz,
  profile text NOT NULL DEFAULT 'balanced' CHECK (profile IN ('savings', 'balanced', 'performance')),
  auto_update boolean NOT NULL DEFAULT false
);
ALTER TABLE public.ai_bridge_control ENABLE ROW LEVEL SECURITY;
CREATE POLICY ai_bridge_control_read ON public.ai_bridge_control
  FOR SELECT TO authenticated USING (user_id = auth.uid());
REVOKE ALL ON public.ai_bridge_control FROM anon, authenticated;
GRANT SELECT ON public.ai_bridge_control TO authenticated;
GRANT ALL ON public.ai_bridge_control TO service_role;

CREATE FUNCTION public.ai_bridge_control_request(p_device uuid, p_action text, p_value jsonb DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_user uuid := auth.uid();
  v_id uuid := gen_random_uuid();
BEGIN
  IF v_user IS NULL OR EXISTS (
    SELECT 1 FROM public.collaborators WHERE user_uid = v_user AND revoked_at IS NULL
  ) THEN RAISE EXCEPTION 'Solo el propietario puede controlar el Bridge'; END IF;
  PERFORM public.business_require_module(v_user, 'ai');
  IF NOT EXISTS (SELECT 1 FROM public.ai_bridge_devices
    WHERE id = p_device AND user_id = v_user AND revoked_at IS NULL) THEN
    RAISE EXCEPTION 'Computadora no vinculada';
  END IF;
  IF p_action IS NULL OR p_action NOT IN ('pause','resume','stop','restart','check','update','defer','profile','auto','diagnose')
    OR (p_action = 'profile' AND (p_value IS NULL OR COALESCE(p_value #>> '{}', '') NOT IN ('savings','balanced','performance')))
    OR (p_action = 'auto' AND (p_value IS NULL OR jsonb_typeof(p_value) <> 'boolean'))
    OR (p_action NOT IN ('profile','auto') AND p_value IS NOT NULL) THEN
    RAISE EXCEPTION 'Control inválido';
  END IF;
  INSERT INTO public.ai_bridge_control(device_id, user_id) VALUES (p_device, v_user)
    ON CONFLICT (device_id) DO NOTHING;
  UPDATE public.ai_bridge_control SET command_id = v_id, command_action = p_action,
    command_value = p_value, command_pending = true, command_at = now()
    WHERE device_id = p_device AND user_id = v_user AND NOT command_pending;
  IF NOT FOUND THEN RAISE EXCEPTION 'Hay un control pendiente'; END IF;
  RETURN v_id;
END;
$$;

-- Only the authenticated Edge worker route may call this function.
CREATE FUNCTION public.ai_bridge_control_sync(p_user uuid, p_device uuid, p_report jsonb, p_ack uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_row public.ai_bridge_control;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.ai_bridge_devices
    WHERE id = p_device AND user_id = p_user AND revoked_at IS NULL) THEN
    RAISE EXCEPTION 'Computadora desvinculada';
  END IF;
  INSERT INTO public.ai_bridge_control(device_id, user_id) VALUES (p_device, p_user)
    ON CONFLICT (device_id) DO NOTHING;
  SELECT * INTO v_row FROM public.ai_bridge_control
    WHERE device_id = p_device AND user_id = p_user FOR UPDATE;
  IF p_ack IS NOT NULL AND v_row.command_id = p_ack AND v_row.command_pending THEN
    UPDATE public.ai_bridge_control SET command_pending = false,
      profile = CASE WHEN command_action = 'profile' THEN command_value #>> '{}' ELSE profile END,
      auto_update = CASE WHEN command_action = 'auto' THEN (command_value #>> '{}')::boolean ELSE auto_update END
      WHERE device_id = p_device;
  END IF;
  UPDATE public.ai_bridge_control SET report = jsonb_set(p_report, '{pendingTasks}', to_jsonb(
    (SELECT count(*) FROM public.ai_jobs WHERE user_id = p_user AND status = 'pending')
  )), reported_at = now()
    WHERE device_id = p_device AND user_id = p_user;
  SELECT * INTO v_row FROM public.ai_bridge_control WHERE device_id = p_device;
  RETURN jsonb_build_object('profile', v_row.profile, 'autoUpdate', v_row.auto_update,
    'command', CASE WHEN v_row.command_pending THEN jsonb_build_object(
      'id', v_row.command_id, 'action', v_row.command_action, 'value', v_row.command_value
    ) ELSE NULL END);
END;
$$;
REVOKE ALL ON FUNCTION public.ai_bridge_control_request(uuid,text,jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ai_bridge_control_request(uuid,text,jsonb) TO authenticated;
REVOKE ALL ON FUNCTION public.ai_bridge_control_sync(uuid,uuid,jsonb,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ai_bridge_control_sync(uuid,uuid,jsonb,uuid) TO service_role;

-- Serialize against the worker claim lock and account for concurrent chats.
CREATE FUNCTION public.ai_bridge_prepare_update(p_user uuid, p_device uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM 1 FROM public.ai_bridge_devices
    WHERE id = p_device AND user_id = p_user AND revoked_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Computadora desvinculada'; END IF;
  IF EXISTS (SELECT 1 FROM public.ai_jobs WHERE user_id = p_user
    AND worker_id = p_device AND status = 'processing') THEN
    RETURN jsonb_build_object('ready', false, 'state', 'busy');
  END IF;
  RETURN public.ai_bridge_worker('prepare_update', p_user, p_device, NULL, NULL);
END;
$$;
REVOKE ALL ON FUNCTION public.ai_bridge_prepare_update(uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ai_bridge_prepare_update(uuid,uuid) TO service_role;
COMMIT;
