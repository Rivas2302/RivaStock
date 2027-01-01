import { serve } from 'https://deno.land/std@0.224.0/http/server.ts';
import { createClient, type SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { createSupabaseApiKeyFetch, withSupabaseAdminKeyMode, resolveSupabaseAdminKey, SUPABASE_PUBLISHABLE_KEY } from '../_shared/supabaseAdminKey.ts';
import { waitForPendingWork, type WorkerWaitListener } from './workerWait.ts';
import { authorizeWorkerRequest } from '../_shared/aiBridgeWorkerAuth.ts';
import { parseCodexUsage } from '../_shared/codexUsage.ts';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? '';
const { key: SUPABASE_ADMIN_KEY, mode: SUPABASE_ADMIN_KEY_MODE } = resolveSupabaseAdminKey(
  Deno.env.get('SUPABASE_SECRET_KEYS'),
);
const AI_BRIDGE_TOKEN = Deno.env.get('AI_BRIDGE_TOKEN') ?? '';
const AI_BRIDGE_OWNER_UID = Deno.env.get('AI_BRIDGE_OWNER_UID') ?? '';
const MAX_BODY_BYTES = 16_384;
const ALLOWED_PROVIDERS = new Set(['mock', 'codex', 'claude']);
const ALLOWED_CODEX_MODELS = new Set(['gpt-6-luna', 'gpt-6.1-sol', 'gpt-6-astra']);
const ALLOWED_REASONING_EFFORTS = new Set(['low', 'medium', 'high', 'xhigh']);
const DEFAULT_ORIGINS = ['https://rivastock.vercel.app', 'http://localhost:5173'];
let workerWaitFallbackLogged = false;

function configuredOrigins(): Set<string> {
  const configured = Deno.env.get('AI_BRIDGE_ALLOWED_ORIGINS');
  return new Set((configured ? configured.split(',') : DEFAULT_ORIGINS)
    .map((origin) => origin.trim()).filter(Boolean));
}

function jsonResponse(body: unknown, status = 200, origin?: string | null): Response {
  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Vary': 'Origin',
  });
  if (origin && configuredOrigins().has(origin)) {
    headers.set('Access-Control-Allow-Origin', origin);
    headers.set('Access-Control-Allow-Headers', 'authorization, x-client-info, apikey, content-type');
    headers.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
  }
  return new Response(status === 204 ? null : JSON.stringify(body), { status, headers });
}

type CodexSandboxMode = 'read-only' | 'workspace-write' | 'danger-full-access';
type CodexSecuritySettings = { codex_sandbox: CodexSandboxMode; allow_project_root: boolean };
const DEFAULT_CODEX_SECURITY: CodexSecuritySettings = { codex_sandbox: 'read-only', allow_project_root: false };

async function codexSecurityForOwner(client: SupabaseClient, ownerUid: string): Promise<CodexSecuritySettings> {
  const [limitsResult, subscriptionResult] = await Promise.all([
    client.rpc('business_limits', { p_owner: ownerUid }),
    client.from('business_subscriptions').select('plan_code').eq('owner_uid', ownerUid).maybeSingle(),
  ]);
  if (limitsResult.error || subscriptionResult.error || !limitsResult.data || typeof limitsResult.data !== 'object') {
    return DEFAULT_CODEX_SECURITY;
  }
  const mode = (limitsResult.data as Record<string, unknown>).codex_sandbox;
  if (mode !== 'read-only' && mode !== 'workspace-write' && mode !== 'danger-full-access') return DEFAULT_CODEX_SECURITY;
  const planCode = subscriptionResult.data?.plan_code ?? 'base';
  const effectiveMode = mode === 'danger-full-access' && planCode !== 'interno' ? 'read-only' : mode;
  return {
    codex_sandbox: effectiveMode,
    allow_project_root: effectiveMode === 'danger-full-access' && planCode === 'interno',
  };
}

async function readJson(req: Request): Promise<Record<string, unknown> | null> {
  const length = Number(req.headers.get('content-length') ?? '0');
  if (length > MAX_BODY_BYTES || !req.body) return null;
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY_BYTES) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  try {
    const body = JSON.parse(new TextDecoder().decode(concatBytes(chunks, size)));
    return body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

function concatBytes(chunks: Uint8Array[], size: number): Uint8Array {
  const combined = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}

function isUuid(value: unknown): value is string {
  return typeof value === 'string'
    && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function constantTimeEqual(left: string, right: string): boolean {
  const a = new TextEncoder().encode(left);
  const b = new TextEncoder().encode(right);
  let difference = a.length ^ b.length;
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    difference |= (a[index] ?? 0) ^ (b[index] ?? 0);
  }
  return difference === 0;
}

function validateWorkerConfiguration(): boolean {
  return Boolean(SUPABASE_URL && SUPABASE_ADMIN_KEY);
}

async function openPostgresWakeListener(ownerUid: string): Promise<WorkerWaitListener> {
  const databaseUrl = Deno.env.get('SUPABASE_DB_URL');
  if (!databaseUrl) throw new Error('Postgres listener is unavailable.');
  const { default: postgres } = await import('npm:postgres@3.4.9');
  const sql = postgres(databaseUrl, {
    max: 1,
    prepare: false,
    connect_timeout: 5,
  });
  let notificationQueued = false;
  let wakeWaiter: ((received: boolean) => void) | null = null;
  try {
    await sql.listen('bridge_wakeup', (payload) => {
      if (payload !== ownerUid) return;
      if (wakeWaiter) {
        const resolve = wakeWaiter;
        wakeWaiter = null;
        resolve(true);
      } else {
        notificationQueued = true;
      }
    });
  } catch {
    await sql.end({ timeout: 1 }).catch(() => undefined);
    throw new Error('Postgres listener setup failed.');
  }
  return {
    waitForOwnerWake(timeoutMs, signal) {
      if (notificationQueued) {
        notificationQueued = false;
        return Promise.resolve(true);
      }
      if (signal?.aborted) return Promise.resolve(false);
      return new Promise((resolve) => {
        let settled = false;
        const finish = (received: boolean) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          signal?.removeEventListener('abort', onAbort);
          if (wakeWaiter === finish) wakeWaiter = null;
          resolve(received);
        };
        const onAbort = () => finish(false);
        const timer = setTimeout(() => finish(false), Math.max(0, timeoutMs));
        wakeWaiter = finish;
        signal?.addEventListener('abort', onAbort, { once: true });
      });
    },
    async close() {
      wakeWaiter?.(false);
      await sql.end({ timeout: 1 });
    },
  };
}

function safeDbError(error: { message?: string } | null, status = 400, origin?: string | null): Response {
  const message = error?.message ?? '';
  if (message.includes('La cuenta del negocio está suspendida. Comunicate con RivaTech.')) {
    return jsonResponse({ error: 'La cuenta está suspendida. Comunicate con RivaTech.' }, 403, origin);
  }
  if (message.includes('Solo el propietario')) return jsonResponse({ error: 'Solo el administrador propietario puede usar IA.' }, 403, origin);
  if (message.includes('ya se usó')) return jsonResponse({ error: 'Esta solicitud ya fue enviada con otros datos.' }, 409, origin);
  if (message.includes('Actualizá el AI Bridge')) return jsonResponse({ error: message }, 409, origin);
  if (message.includes('No se encontró el chat')) return jsonResponse({ error: message }, 404, origin);
  if (message.includes('No se encontró la tarea')) return jsonResponse({ error: message }, 404, origin);
  if (message.includes('Esperá a que termine') || message.includes('Ya hay diez tareas')
    || message.includes('Primero resolvé o descartá la propuesta')
    || message.includes('no se puede cambiar') || message.includes('actualización segura')
    || message.includes('Solo se pueden reintentar')
    || message.includes('propuesta de Conocimientos ya se resolvió')
    || message.includes('clave de reintento')) return jsonResponse({ error: message }, 409, origin);
  if (message.includes('Computadora desvinculada')) return jsonResponse({ error: message }, 401, origin);
  if (message.includes('Resultado inválido') || message.includes('instrucción') || message.includes('Proveedor')
    || message.includes('mensaje debe') || message.includes('Opciones de contexto')
    || message.includes('Modelo') || message.includes('razonamiento') || message.includes('configuración enviada')
    || message.includes('Nombre de computadora') || message.includes('tareas puntuales')
    || message.includes('Solo se pueden borrar tareas de Organizar con IA')
    || message.includes('Período de retención') || message.includes('lápida') || message.includes('Worker inválido')) {
    return jsonResponse({ error: message }, status, origin);
  }
  console.error('[ai-bridge] Database operation failed.');
  return jsonResponse({ error: 'No se pudo completar la operación de IA.' }, 500, origin);
}

serve(withSupabaseAdminKeyMode(async (req) => {
  const origin = req.headers.get('origin');
  if (origin && !configuredOrigins().has(origin)) return jsonResponse({ error: 'Origen no permitido.' }, 403);
  if (req.headers.get('upgrade')?.toLowerCase() === 'websocket') {
    return jsonResponse({ error: 'El worker usa sondeo seguro para detectar tareas.' }, 426, origin);
  }
  if (req.method === 'OPTIONS') return jsonResponse({}, 204, origin);
  if (req.method !== 'POST') return jsonResponse({ error: 'Método no permitido.' }, 405, origin);

  const body = await readJson(req);
  if (!body) return jsonResponse({ error: 'Solicitud inválida o demasiado grande.' }, 413, origin);
  const action = body.action;

  if (action === 'worker_pending_work' || action === 'worker_wait') {
    if (!validateWorkerConfiguration()) return jsonResponse({ error: 'El AI Bridge no está configurado en el servidor.' }, 503, origin);
    if (!isUuid(body.worker_id)) return jsonResponse({ error: 'Identificador de worker inválido.' }, 400, origin);
    if (action === 'worker_wait'
      && (typeof body.timeout_s !== 'number' || !Number.isInteger(body.timeout_s)
        || body.timeout_s < 1 || body.timeout_s > 55
        || Object.keys(body).some((key) => !['action', 'worker_id', 'timeout_s'].includes(key)))) {
      return jsonResponse({ error: 'Duración de espera inválida.' }, 400, origin);
    }
    const authorization = req.headers.get('authorization') ?? '';
    const suppliedToken = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
    const serviceClient = createClient(SUPABASE_URL, SUPABASE_ADMIN_KEY, {
      auth: { autoRefreshToken: false, persistSession: false },
      global: { fetch: createSupabaseApiKeyFetch(SUPABASE_ADMIN_KEY) },
    });
    let ownerUid: string | null = null;
    if (suppliedToken.length >= 32 && suppliedToken.length <= 256) {
      const { data: authorizedUid, error: authorizationError } = await serviceClient.rpc('ai_bridge_authorize_device', {
        p_device_id: body.worker_id,
        p_token: suppliedToken,
      });
      if (!authorizationError && isUuid(authorizedUid)) ownerUid = authorizedUid;
    }
    let legacyOwner: string | null = null;
    if (!ownerUid && AI_BRIDGE_TOKEN.length >= 32 && isUuid(AI_BRIDGE_OWNER_UID)
      && constantTimeEqual(suppliedToken, AI_BRIDGE_TOKEN)) {
      const { data: deviceHistory, error: deviceError } = await serviceClient.from('ai_bridge_devices')
        .select('id').eq('user_id', AI_BRIDGE_OWNER_UID).limit(1).maybeSingle();
      if (!deviceError && !deviceHistory) legacyOwner = AI_BRIDGE_OWNER_UID;
    }
    ownerUid ??= legacyOwner;
    if (!ownerUid) return jsonResponse({ error: 'Conexión del AI Bridge inválida, vencida o desvinculada.' }, 401, origin);
    let security: CodexSecuritySettings | undefined;
    if (action === 'worker_wait') {
      const { data: device, error: deviceError } = await serviceClient.from('ai_bridge_devices')
        .select('state, current_job_id')
        .eq('id', body.worker_id).eq('user_id', ownerUid).is('revoked_at', null).maybeSingle();
      if (deviceError) return safeDbError(deviceError, 400, origin);
      let workerState = device?.state === 'busy' ? 'busy' : 'idle';
      let currentJobId = isUuid(device?.current_job_id) ? device.current_job_id : null;
      if (!device && legacyOwner) {
        const { data: legacyWorker, error: legacyWorkerError } = await serviceClient.from('ai_bridge_workers')
          .select('state, current_job_id').eq('user_id', ownerUid).eq('worker_id', body.worker_id).maybeSingle();
        if (legacyWorkerError) return safeDbError(legacyWorkerError, 400, origin);
        workerState = legacyWorker?.state === 'busy' ? 'busy' : 'idle';
        currentJobId = isUuid(legacyWorker?.current_job_id) ? legacyWorker.current_job_id : null;
      }
      const { error: heartbeatError } = await serviceClient.rpc('ai_bridge_worker', {
        p_action: 'heartbeat',
        p_owner_uid: ownerUid,
        p_worker_id: body.worker_id,
        p_job_id: currentJobId,
        p_result: { state: workerState },
      });
      if (heartbeatError) return safeDbError(heartbeatError, 401, origin);
      security = await codexSecurityForOwner(serviceClient, ownerUid);
    }
    const probe = async (): Promise<Record<string, unknown>> => {
      const { data, error } = await serviceClient.rpc('bridge_pending_work', {
        p_worker: body.worker_id,
        p_token: suppliedToken,
        p_legacy_owner: legacyOwner,
      });
      if (error) throw new Error('Conexión del AI Bridge inválida, vencida o desvinculada.');
      return data && typeof data === 'object' && !Array.isArray(data) ? data as Record<string, unknown> : {};
    };
    if (action === 'worker_pending_work') {
      try {
        return jsonResponse({ work: await probe() }, 200, origin);
      } catch {
        return jsonResponse({ error: 'Conexión del AI Bridge inválida, vencida o desvinculada.' }, 401, origin);
      }
    }
    try {
      const result = await waitForPendingWork({
        timeoutMs: Number(body.timeout_s) * 1_000,
        probe,
        openListener: () => openPostgresWakeListener(ownerUid),
        signal: req.signal,
        pollIntervalMs: 750,
        onFallback: () => {
          if (workerWaitFallbackLogged) return;
          workerWaitFallbackLogged = true;
          console.warn('[ai-bridge] worker_wait is using bounded RPC polling fallback.');
        },
      });
      const response = jsonResponse({ work: result.work, ...(security ? { security } : {}) }, 200, origin);
      response.headers.set('X-AI-Bridge-Wakeup', result.wakeup);
      return response;
    } catch (error) {
      if (req.signal.aborted) return jsonResponse({ work: {} }, 200, origin);
      if (error instanceof Error && error.message === 'Conexión del AI Bridge inválida, vencida o desvinculada.') {
        return jsonResponse({ error: error.message }, 401, origin);
      }
      return jsonResponse({ error: 'No se pudo consultar la cola del AI Bridge.' }, 503, origin);
    }
  }

  if (action === 'worker_heartbeat' || action === 'worker_claim'
    || action === 'worker_claim_text_generation' || action === 'worker_stream'
    || action === 'worker_complete' || action === 'worker_fail'
    || action === 'worker_workspace' || action === 'worker_context'
    || action === 'worker_timing' || action === 'worker_metrics' || action === 'worker_compaction_write'
    || action === 'worker_update_prepare' || action === 'worker_start' || action === 'worker_bridge_control'
    || action === 'worker_chat_tombstones' || action === 'worker_chat_tombstones_ack' || action === 'worker_codex_usage') {
    if (!validateWorkerConfiguration()) return jsonResponse({ error: 'El AI Bridge no está configurado en el servidor.' }, 503, origin);
    if (!isUuid(body.worker_id)) return jsonResponse({ error: 'Identificador de worker inválido.' }, 400, origin);

    const serviceClient = createClient(SUPABASE_URL, SUPABASE_ADMIN_KEY, {
      auth: { autoRefreshToken: false, persistSession: false },
      global: { fetch: createSupabaseApiKeyFetch(SUPABASE_ADMIN_KEY) },
    });
    const { ownerUid } = await authorizeWorkerRequest(serviceClient, body.worker_id,
      req.headers.get('authorization'), { token: AI_BRIDGE_TOKEN, ownerUid: AI_BRIDGE_OWNER_UID });
    if (!ownerUid) return jsonResponse({ error: 'Conexión del AI Bridge inválida, vencida o desvinculada.' }, 401, origin);

    if (action==='worker_compaction_write') {
      if (!isUuid(body.job_id) || typeof body.token!=='string' || !/^[a-f0-9]{32}$/.test(body.token)
        || typeof body.summary!=='string' || body.summary.trim().length<1 || body.summary.length>1600)
        return jsonResponse({error:'Resumen inválido.'},400,origin);
      const {data,error}=await serviceClient.rpc('ai_workspace_compaction_write',{
        p_owner:ownerUid,p_worker:body.worker_id,p_job:body.job_id,p_token:body.token,p_summary:body.summary,
      });
      return error ? jsonResponse({error:'No se pudo guardar el resumen.'},409,origin) : jsonResponse({data},200,origin);
    }

    if (action === 'worker_codex_usage') {
      const report = parseCodexUsage(body.report);
      if (!report) return jsonResponse({ error: 'Reporte de Codex inválido.' }, 400, origin);
      const { data: linked, error: linkError } = await serviceClient.from('ai_bridge_devices')
        .select('id').eq('id', body.worker_id).eq('user_id', ownerUid).is('revoked_at', null).maybeSingle();
      if (linkError || !linked) return jsonResponse({ error: 'Computadora desvinculada.' }, 403, origin);
      const { error } = await serviceClient.from('ai_bridge_codex_usage').upsert({
        device_id: body.worker_id, owner_id: ownerUid, report, checked_at: new Date().toISOString(),
      }, { onConflict: 'device_id' });
      if (error) return safeDbError(error, 400, origin);
      return jsonResponse({ data: true }, 200, origin);
    }

    if (action === 'worker_bridge_control') {
      const r = body.report as Record<string, unknown> | undefined;
      const version = (v: unknown) => typeof v === 'string' && /^\d+\.\d+\.\d+$/.test(v) ? v : null;
      const metric = (v: unknown, max: number) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= max ? v : null;
      if (!r || !['connected', 'paused', 'updating', 'attention', 'reconnecting'].includes(String(r.state))
        || (body.ack != null && !isUuid(body.ack))) return jsonResponse({ error: 'Reporte inválido.' }, 400, origin);
      const report = {
        state: r.state, version: version(r.version), availableVersion: version(r.availableVersion),
        launcherVersion: version(r.launcherVersion),
        cpuPercent: metric(r.cpuPercent, 100), memoryBytes: metric(r.memoryBytes, 1e13),
        freeBytes: metric(r.freeBytes, 1e15),
        uptimeSeconds: metric(r.uptimeSeconds, 1e10),
        signedUpdates: r.signedUpdates === true,
        deferredUntil: typeof r.deferredUntil === 'string' && Number.isFinite(Date.parse(r.deferredUntil)) ? r.deferredUntil : null,
        history: Array.isArray(r.history) ? r.history.slice(0, 10).flatMap((item: unknown) => {
          if (!item || typeof item !== 'object') return [];
          const entry = item as Record<string, unknown>;
          if (!version(entry.version) || !['installed', 'rolled_back'].includes(String(entry.result))
            || typeof entry.at !== 'string' || !Number.isFinite(Date.parse(entry.at))) return [];
          return [{ version: version(entry.version), result: entry.result, at: entry.at }];
        }) : [],
        events: Array.isArray(r.events) ? r.events.slice(0, 20).flatMap((item: unknown) => {
          if (!item || typeof item !== 'object') return [];
          const entry = item as Record<string, unknown>;
          if (!['update_installed', 'rollback', 'connected', 'authorization', 'offline', 'attention'].includes(String(entry.code))
            || typeof entry.at !== 'string' || !Number.isFinite(Date.parse(entry.at))) return [];
          return [{ code: entry.code, at: entry.at }];
        }) : [],
      };
      const { data, error } = await serviceClient.rpc('ai_bridge_control_sync', {
        p_user: ownerUid, p_device: body.worker_id, p_report: report, p_ack: body.ack ?? null,
      });
      if (error) return safeDbError(error, 400, origin);
      return jsonResponse(data, 200, origin);
    }

    if (action === 'worker_update_prepare') {
      const { data, error } = await serviceClient.rpc('ai_bridge_prepare_update', {
        p_user: ownerUid, p_device: body.worker_id,
      });
      if (error) return safeDbError(error, 400, origin);
      return jsonResponse({ data }, 200, origin);
    }

    if (action === 'worker_timing') {
      if (!isUuid(body.job_id) || !['context_ready_at', 'first_codex_event_at'].includes(String(body.phase))
        || typeof body.elapsed_ms !== 'number' || !Number.isInteger(body.elapsed_ms)
        || body.elapsed_ms < 0 || body.elapsed_ms > 600_000
        || Object.keys(body).some((key) => !['action', 'worker_id', 'job_id', 'phase', 'elapsed_ms'].includes(key))) {
        return jsonResponse({ error: 'Marca de tiempo inválida.' }, 400, origin);
      }
      const { data, error } = await serviceClient.rpc('ai_job_record_timing', {
        p_owner: ownerUid,
        p_worker_id: body.worker_id,
        p_job_id: body.job_id,
        p_phase: body.phase,
        p_elapsed_ms: body.elapsed_ms,
      });
      if (error) return safeDbError(error, 400, origin);
      return jsonResponse({ recorded: data === true }, 200, origin);
    }

    if (action === 'worker_metrics') {
      const allowedMetrics = new Set([
        'created_to_claim_ms', 'worker_context_ms', 'claim_to_context_ready_ms', 'business_card_ms',
        'memory_retrieval_including_embedding_ms', 'query_embedding_ms', 'chat_history_index_ms',
        'knowledge_retrieval_ms', 'codex_start_elapsed_ms', 'codex_first_event_elapsed_ms',
        'codex_start_to_first_event_ms', 'codex_first_event_to_final_ms', 'response_save_ms', 'claimed_to_saved_ms', 'created_to_saved_ms', 'prompt_chars',
        'response_chars', 'model_id', 'reasoning_effort', 'chat_session', 'tool_calls',
      ]);
      const measurements = body.measurements;
      if (!isUuid(body.job_id) || !measurements || typeof measurements !== 'object' || Array.isArray(measurements)
        || Object.keys(measurements as Record<string, unknown>).some((key) => !allowedMetrics.has(key))) {
        return jsonResponse({ error: 'Mediciones inválidas.' }, 400, origin);
      }
      const { data, error } = await serviceClient.rpc('ai_job_record_measurements', {
        p_owner: ownerUid, p_worker_id: body.worker_id, p_job_id: body.job_id, p_measurements: measurements,
      });
      if (error) return safeDbError(error, 400, origin);
      return jsonResponse({ recorded: data === true }, 200, origin);
    }

    if (action === 'worker_chat_tombstones' || action === 'worker_chat_tombstones_ack') {
      const chatIds = body.chat_ids;
      if (action === 'worker_chat_tombstones_ack'
        && (!Array.isArray(chatIds) || chatIds.length < 1 || chatIds.length > 50 || !chatIds.every(isUuid))) {
        return jsonResponse({ error: 'Lista de lápidas inválida.' }, 400, origin);
      }
      const { data, error } = await serviceClient.rpc('ai_bridge_chat_tombstones', {
        p_owner: ownerUid,
        p_worker: body.worker_id,
        p_operation: action === 'worker_chat_tombstones' ? 'list' : 'ack',
        p_ids: action === 'worker_chat_tombstones_ack' ? chatIds : null,
      });
      if (error) return safeDbError(error, 400, origin);
      return jsonResponse(data ?? {}, 200, origin);
    }

    if (action === 'worker_workspace') {
      const { data, error } = await serviceClient.from('ai_workspace_files')
        .select('path, content, updated_at')
        .eq('user_id', ownerUid)
        .order('path', { ascending: true });
      if (error) return safeDbError(error, 400, origin);
      return jsonResponse({ files: data ?? [] }, 200, origin);
    }
    if (action === 'worker_context') {
      if (!isUuid(body.job_id)) return jsonResponse({ error: 'Identificador de tarea inválido.' }, 400, origin);
      const { data: job, error: jobError } = await serviceClient.from('ai_jobs')
        .select('include_business_context, include_project_context, model_id, reasoning_effort, chat_id, provider, task_type')
        .eq('id', body.job_id).eq('user_id', ownerUid)
        .eq('worker_id', body.worker_id).eq('status', 'processing').maybeSingle();
      if (jobError) return safeDbError(jobError, 400, origin);
      if (!job) return jsonResponse({ error: 'La tarea no está reservada por este worker.' }, 409, origin);

      let internalAgent = null;
      if (job.chat_id) {
        const { data, error } = await serviceClient.rpc('ai_agent_job_guard', {
          p_action:'context', p_owner:ownerUid, p_worker:body.worker_id, p_job:body.job_id,
        });
        if (error) return jsonResponse({ error:'El agente está pausado o cambió.' },409,origin);
        internalAgent = data?.restricted === true ? data : null;
        if (internalAgent?.tools?.includes('agente_consultar')) {
          const {data:delegates,error:delegateError}=await serviceClient.rpc('ai_agent_delegate_list',{
            p_owner:ownerUid,p_worker:body.worker_id,p_job:body.job_id,
          });
          if(delegateError) return jsonResponse({error:'No se pudieron cargar los agentes autorizados.'},409,origin);
          internalAgent={...internalAgent,delegates};
        }
        if (internalAgent && body.internal_agent_protocol !== 2)
          return jsonResponse({ error:'Este agente requiere un Bridge compatible.' },409,origin);
      }
      const destination = internalAgent ? null : job.task_type === 'fb_copywriting' ? 'marketing'
        : job.task_type === 'text_generation' && job.chat_id ? 'interno' : null;
      let teachingRules: string[] = [];
      if (destination) {
        const { data, error } = await serviceClient.rpc('ai_teaching_rules', {
          p_owner: ownerUid, p_destination: destination,
        });
        if (error) return safeDbError(error, 400, origin);
        if (!Array.isArray(data) || !data.every((rule: unknown) => typeof rule === 'string')) {
          return jsonResponse({ error: 'No se pudieron verificar las enseñanzas.' }, 409, origin);
        }
        teachingRules = data;
      }

      let providerSessionId: string | null = null;
      let recoveryHistory: Array<{role: string; content: string}> = [];
      if (job.chat_id && internalAgent) {
        const { data, error } = await serviceClient.rpc('ai_agent_session_get', {
          p_owner: ownerUid, p_worker: body.worker_id, p_job: body.job_id,
        });
        if (error) return jsonResponse({ error: 'No se pudo verificar la sesión del agente.' }, 409, origin);
        providerSessionId = typeof data === 'string' ? data : null;
          const { data: history, error: historyError } = await serviceClient.rpc('ai_agent_session_history', {
            p_owner: ownerUid, p_worker: body.worker_id, p_job: body.job_id,
          });
          if (historyError) return jsonResponse({ error: 'No se pudo verificar el historial del agente.' }, 409, origin);
          if (Array.isArray(history)) recoveryHistory = history;
      } else if (job.chat_id) {
        const { data: chat, error: chatError } = await serviceClient.from('ai_chats')
          .select('provider_session_id')
          .eq('id', job.chat_id).eq('user_id', ownerUid).maybeSingle();
        if (chatError) return safeDbError(chatError, 400, origin);
        providerSessionId = chat?.provider_session_id ?? null;
        // A missing local provider session also needs the persisted chat history.
        const {data:history,error:historyError}=await serviceClient.rpc('ai_workspace_general_history',{
          p_owner:ownerUid,p_worker:body.worker_id,p_job:body.job_id,
        });
        if (historyError) return jsonResponse({error:'No se pudo verificar el historial del chat.'},409,origin);
        if (Array.isArray(history)) recoveryHistory=history;
      }

      let business = null;
      let businessCardMs = 0;
      if (job.chat_id && !internalAgent) {
        const businessCardStarted = performance.now();
        const { data: businessCard, error: businessError } = await serviceClient.rpc('ai_business_card', {
          p_owner: ownerUid,
        });
        if (businessError) return safeDbError(businessError, 400, origin);
        businessCardMs = Math.round(performance.now() - businessCardStarted);
        business = businessCard ?? null;
      }

      let products: Array<Record<string, unknown>> = [];
      let totalProducts = 0;
      if (!internalAgent && job.include_business_context && job.provider !== 'codex') {
        const { data, count, error } = await serviceClient.from('products')
          .select('name, category, description, purchase_price, sale_price, stock, min_stock', { count: 'exact' })
          .eq('user_id', ownerUid)
          .order('name', { ascending: true })
          .limit(100);
        if (error) return safeDbError(error, 400, origin);
        products = data ?? [];
        totalProducts = count ?? products.length;
      }

      let compaction=null;
      if (job.chat_id && body.internal_agent_protocol===2) {
        const {data,error}=await serviceClient.rpc('ai_workspace_compaction_snapshot',{
          p_owner:ownerUid,p_worker:body.worker_id,p_job:body.job_id,
        });
        if (!error) compaction=data;
      }
      return jsonResponse({
        include_business_context: job.include_business_context,
        include_project_context: job.include_project_context,
        model_id: internalAgent?.model ?? job.model_id ?? 'gpt-6-luna',
        reasoning_effort: internalAgent?.effort ?? job.reasoning_effort ?? 'low',
        chat_id: job.chat_id,
        provider_session_id: providerSessionId,
        recovery_history: recoveryHistory,
        compaction,
        internal_agent: internalAgent,
        business_card_ms: businessCardMs,
        business,
        products,
        total_products: totalProducts,
        teaching_rules: teachingRules,
      }, 200, origin);
    }

    let rpcAction: string;
    let jobId: string | null = null;
    let payload: Record<string, unknown> | null = null;
    let restrictedAgentCompletion = false;
    switch (action) {
      case 'worker_heartbeat':
        if (body.state !== 'idle' && body.state !== 'busy') return jsonResponse({ error: 'Estado de worker inválido.' }, 400, origin);
        if (body.job_id !== undefined && body.job_id !== null && !isUuid(body.job_id)) return jsonResponse({ error: 'Identificador de tarea inválido.' }, 400, origin);
        rpcAction = 'heartbeat';
        jobId = typeof body.job_id === 'string' ? body.job_id : null;
        payload = { state: body.state };
        break;
      case 'worker_claim':
        rpcAction = 'claim';
        break;
      case 'worker_claim_text_generation':
        if (Object.keys(body).some((key) => !['action', 'worker_id'].includes(key))) {
          return jsonResponse({ error: 'Solicitud de reclamo inválida.' }, 400, origin);
        }
        {
          const { data, error } = await serviceClient.rpc('ai_bridge_claim_chat_text_job', {
            p_owner: ownerUid,
            p_worker_id: body.worker_id,
          });
          if (error) return safeDbError(error, 400, origin);
          if (data && typeof data === 'object' && 'id' in data && isUuid((data as Record<string, unknown>).id)) {
            const { data: timings, error: timingError } = await serviceClient.from('ai_jobs')
              .select('created_at, started_at, timings')
              .eq('id', (data as Record<string, unknown>).id).eq('user_id', ownerUid)
              .eq('worker_id', body.worker_id).eq('status', 'processing').maybeSingle();
            if (timingError) return safeDbError(timingError, 400, origin);
            if (timings) Object.assign(data, timings);
          }
          return jsonResponse({ data: data ?? null }, 200, origin);
        }
      case 'worker_stream': {
        const activity = body.activity;
        const allowedKeys = new Set(['action', 'worker_id', 'job_id', 'seq', 'text', 'activity']);
        const activityKeys = activity && typeof activity === 'object' && !Array.isArray(activity)
          ? Object.keys(activity as Record<string, unknown>) : [];
        if (!isUuid(body.job_id) || !Number.isInteger(body.seq) || Number(body.seq) < 1
          || typeof body.text !== 'string' || body.text.length > 20_000
          || Object.keys(body).some((key) => !allowedKeys.has(key))
          || !activity || typeof activity !== 'object' || Array.isArray(activity)) {
          return jsonResponse({ error: 'Actualización de conversación inválida.' }, 400, origin);
        }
        const record = activity as Record<string, unknown>;
        if (!['thinking', 'searching_web', 'tool', 'writing'].includes(String(record.kind))
          || typeof record.label !== 'string' || new TextEncoder().encode(record.label).byteLength > 300
          || activityKeys.some((key) => !['kind', 'label', 'tool'].includes(key))
          || (record.tool !== undefined && (typeof record.tool !== 'string' || record.tool.length > 80))) {
          return jsonResponse({ error: 'Actividad de conversación inválida.' }, 400, origin);
        }
        const { data, error } = await serviceClient.rpc('ai_job_stream_upsert', {
          p_owner: ownerUid,
          p_worker_id: body.worker_id,
          p_job_id: body.job_id,
          p_seq: body.seq,
          p_text: body.text,
          p_activity: activity,
        });
        if (error) return safeDbError(error, 400, origin);
        return jsonResponse({ cancel: data === true }, 200, origin);
      }
      case 'worker_update_prepare':
        rpcAction = 'prepare_update';
        break;
      case 'worker_start':
        rpcAction = 'start';
        break;
      case 'worker_complete':
        if (!isUuid(body.job_id) || typeof body.output !== 'string' || body.output.trim().length === 0 || body.output.length > 20_000) {
          return jsonResponse({ error: 'Resultado inválido.' }, 400, origin);
        }
        if (body.session_id !== undefined && (typeof body.session_id !== 'string'
          || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,255}$/.test(body.session_id))) {
          return jsonResponse({ error: 'Identificador de sesión inválido.' }, 400, origin);
        }
        if (body.action_request_ids !== undefined
          && (!Array.isArray(body.action_request_ids) || body.action_request_ids.length > 10 || !body.action_request_ids.every(isUuid))) {
          return jsonResponse({ error: 'Referencias de propuestas inválidas.' }, 400, origin);
        }
        {
          const { data, error } = await serviceClient.rpc('ai_agent_job_guard', {
            p_action:'complete', p_owner:ownerUid, p_worker:body.worker_id, p_job:body.job_id,
          });
          if (error) return jsonResponse({ error:'La configuración del agente cambió antes de guardar.' },409,origin);
          restrictedAgentCompletion = data?.restricted === true;
          if (restrictedAgentCompletion && typeof body.session_id !== 'string')
            return jsonResponse({ error:'El agente requiere una sesión válida.' },403,origin);
        }
        rpcAction = 'complete';
        jobId = body.job_id;
        payload = {
          output: body.output,
          ...(Array.isArray(body.action_request_ids) ? { action_request_ids: body.action_request_ids } : {}),
          ...(typeof body.session_id === 'string' ? { session_id: body.session_id } : {}),
        };
        break;
      default:
        if (!isUuid(body.job_id) || typeof body.error !== 'string' || body.error.trim().length === 0 || body.error.length > 1000) {
          return jsonResponse({ error: 'Error de tarea inválido.' }, 400, origin);
        }
        rpcAction = 'fail';
        jobId = body.job_id;
        payload = { error: body.error };
    }

    if ((action === 'worker_complete' || action === 'worker_fail') && jobId) {
      const { data: chatJob, error: chatJobError } = await serviceClient.from('ai_jobs')
        .select('chat_id').eq('id', jobId).eq('user_id', ownerUid).maybeSingle();
      if (chatJobError) return safeDbError(chatJobError, 400, origin);
      if (chatJob?.chat_id) {
        const { data: chatResult, error: chatFinishError } = restrictedAgentCompletion
          ? await serviceClient.rpc('ai_agent_session_finish', {
            p_owner: ownerUid, p_worker: body.worker_id, p_job: jobId,
            p_output: payload?.output, p_session: payload?.session_id, p_actions: payload?.action_request_ids ?? [],
          })
          : await serviceClient.rpc('ai_bridge_finish_chat_job_with_actions', {
          p_owner: ownerUid,
          p_worker_id: body.worker_id,
          p_job_id: jobId,
          p_success: action === 'worker_complete',
          p_output: action === 'worker_complete' ? payload?.output ?? null : null,
          p_error: action === 'worker_fail' ? payload?.error ?? null : null,
          p_session_id: action === 'worker_complete' ? payload?.session_id ?? null : null,
          p_action_request_ids: action === 'worker_complete' ? payload?.action_request_ids ?? [] : [],
        });
        if (chatFinishError) return safeDbError(chatFinishError, 400, origin);
        return jsonResponse({ data: chatResult }, 200, origin);
      }
    }

    const { data, error } = await serviceClient.rpc('ai_bridge_worker', {
      p_action: rpcAction,
      p_owner_uid: ownerUid,
      p_worker_id: body.worker_id,
      p_job_id: jobId,
      p_result: payload,
    });
    if (error) return safeDbError(error, 400, origin);
    if (action === 'worker_claim' && data && typeof data === 'object'
      && '__update_requested' in data && data.__update_requested === true) {
      return jsonResponse(body.supports_update_signal === true
        ? { data: null, should_stop: true }
        : { data: null }, 200, origin);
    }
    const security = action === 'worker_heartbeat'
      ? await codexSecurityForOwner(serviceClient, ownerUid)
      : undefined;
    if (action === 'worker_claim' && data && typeof data === 'object' && 'id' in data
      && isUuid((data as Record<string, unknown>).id)) {
      const { data: job, error: jobError } = await serviceClient.from('ai_jobs')
        .select('chat_id, created_at, started_at, timings')
        .eq('id', (data as Record<string, unknown>).id).eq('user_id', ownerUid)
        .eq('worker_id', body.worker_id).eq('status', 'processing').maybeSingle();
      if (jobError) return safeDbError(jobError, 400, origin);
      if (job) Object.assign(data, job);
    }
    return jsonResponse({ data, ...(security ? { security } : {}) }, 200, origin);
  }

  const authorization = req.headers.get('authorization');
  if (!authorization) return jsonResponse({ error: 'No autenticado.' }, 401, origin);
  if (!SUPABASE_URL || !SUPABASE_PUBLISHABLE_KEY) return jsonResponse({ error: 'El backend de IA no está configurado.' }, 503, origin);
  const userClient = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
    global: { headers: { Authorization: authorization } },
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const { data: { user }, error: authError } = await userClient.auth.getUser();
  if (authError || !user) return jsonResponse({ error: 'La sesión no es válida.' }, 401, origin);

  if (action === 'bridge_control_request') {
    if (!isUuid(body.device_id) || typeof body.control !== 'string') {
      return jsonResponse({ error: 'Control inválido.' }, 400, origin);
    }
    const { data, error } = await userClient.rpc('ai_bridge_control_request', {
      p_device: body.device_id, p_action: body.control, p_value: body.value ?? null,
    });
    if (error) return safeDbError(error, 400, origin);
    return jsonResponse({ id: data }, 200, origin);
  }

  if (action === 'pair_device') {
    const name = typeof body.name === 'string' ? body.name : 'Mi PC';
    if (name.trim().length < 1 || name.length > 80) return jsonResponse({ error: 'El nombre de la PC debe tener entre 1 y 80 caracteres.' }, 400, origin);
    const { data, error } = await userClient.rpc('pair_ai_bridge_device', { p_name: name });
    if (error) return safeDbError(error, 400, origin);
    const adminClient = createClient(SUPABASE_URL, SUPABASE_ADMIN_KEY, {
      auth: { autoRefreshToken: false, persistSession: false },
      global: { fetch: createSupabaseApiKeyFetch(SUPABASE_ADMIN_KEY) },
    });
    const security = await codexSecurityForOwner(adminClient, user.id);
    return jsonResponse({ pairing: data, endpoint: `${SUPABASE_URL.replace(/\/$/, '')}/functions/v1/ai-bridge`, security }, 200, origin);
  }

  if (action === 'revoke_device') {
    if (!isUuid(body.device_id)) return jsonResponse({ error: 'Identificador de computadora inválido.' }, 400, origin);
    const { error } = await userClient.rpc('revoke_ai_bridge_device', { p_device_id: body.device_id });
    if (error) return safeDbError(error, 400, origin);
    return jsonResponse({ revoked: true }, 200, origin);
  }

  if (action === 'create') {
    if (!isUuid(body.idempotency_key) || typeof body.provider !== 'string'
      || !ALLOWED_PROVIDERS.has(body.provider) || typeof body.input !== 'string'
      || body.input.trim().length === 0 || body.input.length > 8000
      || (body.include_business_context !== undefined && typeof body.include_business_context !== 'boolean')
      || (body.include_project_context !== undefined && typeof body.include_project_context !== 'boolean')
      || (body.model_id !== undefined && body.model_id !== null
        && (typeof body.model_id !== 'string' || !ALLOWED_CODEX_MODELS.has(body.model_id)))
      || (body.reasoning_effort !== undefined && body.reasoning_effort !== null
        && (typeof body.reasoning_effort !== 'string' || !ALLOWED_REASONING_EFFORTS.has(body.reasoning_effort)))) {
      return jsonResponse({ error: 'Elegí un proveedor e ingresá una instrucción de hasta 8000 caracteres.' }, 400, origin);
    }
    const { data, error } = await userClient.rpc('ai_create_job_with_model', {
      p_idempotency_key: body.idempotency_key,
      p_provider: body.provider,
      p_input: body.input,
      p_include_business_context: body.include_business_context === true,
      p_include_project_context: body.include_project_context === true,
      p_model_id: typeof body.model_id === 'string' ? body.model_id : null,
      p_reasoning_effort: typeof body.reasoning_effort === 'string' ? body.reasoning_effort : null,
    });
    if (error) return safeDbError(error, 400, origin);
    return jsonResponse({ job: data }, 201, origin);
  }

  if (action === 'chat_list') {
    const serviceClient = createClient(SUPABASE_URL, SUPABASE_ADMIN_KEY, {
      auth: { autoRefreshToken: false, persistSession: false },
      global: { fetch: createSupabaseApiKeyFetch(SUPABASE_ADMIN_KEY) },
    });
    const { error: retentionError } = await serviceClient.rpc('ai_apply_history_retention', { p_owner: user.id });
    if (retentionError) return safeDbError(retentionError, 400, origin);
    const requestedOffset = body.offset;
    if (requestedOffset !== undefined && (typeof requestedOffset !== 'number'
      || !Number.isSafeInteger(requestedOffset) || requestedOffset < 0 || requestedOffset > 1_000_000)) {
      return jsonResponse({ error: 'La página de chats solicitada no es válida.' }, 400, origin);
    }
    const offset = requestedOffset ?? 0;
    const limit = Number.isSafeInteger(body.limit) && Number(body.limit) > 0
      ? Math.min(Number(body.limit), 50) : 50;
    const recentCutoff = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
    const [{ data, error, count }, { count: olderCount, error: olderCountError }] = await Promise.all([
      userClient.from('ai_chats')
        .select('id, provider, title, last_message_preview, model_id, reasoning_effort, created_at, updated_at, last_message_at', { count: 'exact' })
        .order('last_message_at', { ascending: false }).order('id', { ascending: true }).range(offset, offset + limit - 1),
      userClient.from('ai_chats')
        .select('id', { count: 'exact', head: true }).lt('last_message_at', recentCutoff),
    ]);
    if (error) return safeDbError(error, 400, origin);
    if (olderCountError) return safeDbError(olderCountError, 400, origin);
    const chats = data ?? [];
    let busyChatIds = new Set<string>();
    if (chats.length) {
      const { data: activeJobs, error: activeJobsError } = await serviceClient.from('ai_jobs')
        .select('chat_id').eq('user_id', user.id).in('chat_id', chats.map((chat) => chat.id))
        .in('status', ['pending', 'processing']);
      if (activeJobsError) return safeDbError(activeJobsError, 400, origin);
      busyChatIds = new Set((activeJobs ?? []).map((job) => job.chat_id));
    }
    const totalCount = count ?? 0;
    const nextOffset = offset + chats.length;
    return jsonResponse({
      chats: chats.map((chat) => ({ ...chat, has_pending_job: busyChatIds.has(chat.id) })),
      total_count: totalCount,
      older_than_30_days_count: olderCount ?? 0,
      recent_cutoff: recentCutoff,
      has_more: nextOffset < totalCount,
      next_offset: nextOffset,
    }, 200, origin);
  }

  if (action === 'chat_delete') {
    if (!isUuid(body.chat_id)) return jsonResponse({ error: 'Identificador de chat inválido.' }, 400, origin);
    const { data, error } = await userClient.rpc('ai_delete_chat', { p_chat_id: body.chat_id });
    if (error) return safeDbError(error, 400, origin);
    return jsonResponse({ deleted: data === true }, 200, origin);
  }

  if (action === 'task_delete') {
    if (!isUuid(body.job_id)) return jsonResponse({ error: 'Identificador de tarea inválido.' }, 400, origin);
    const { data, error } = await userClient.rpc('ai_delete_task', { p_job_id: body.job_id });
    if (error) return safeDbError(error, 400, origin);
    return jsonResponse({ deleted: data === true }, 200, origin);
  }

  if (action === 'knowledge_task_delete') {
    if (!isUuid(body.job_id)) return jsonResponse({ error: 'Identificador de tarea inválido.' }, 400, origin);
    const { data, error } = await userClient.rpc('knowledge_delete_organize_task', { p_job_id: body.job_id });
    if (error) return safeDbError(error, 400, origin);
    return jsonResponse({ deleted: data === true }, 200, origin);
  }

  if (action === 'tasks_delete_all') {
    const { data, error } = await userClient.rpc('ai_delete_all_tasks');
    if (error) return safeDbError(error, 400, origin);
    return jsonResponse({ deleted_count: typeof data === 'number' ? data : 0 }, 200, origin);
  }

  if (action === 'history_settings_get') {
    const { data, error } = await userClient.from('ai_history_settings')
      .select('retention_days, updated_at').maybeSingle();
    if (error) return safeDbError(error, 400, origin);
    return jsonResponse({ retention_days: data?.retention_days ?? null, updated_at: data?.updated_at ?? null }, 200, origin);
  }

  if (action === 'history_settings_update') {
    const days = body.retention_days;
    if (days !== null && days !== 30 && days !== 90 && days !== 180 && days !== 365) {
      return jsonResponse({ error: 'Elegí una retención válida.' }, 400, origin);
    }
    const { data, error } = await userClient.rpc('ai_update_history_settings', { p_retention_days: days });
    if (error) return safeDbError(error, 400, origin);
    return jsonResponse({ retention_days: data?.retention_days ?? null, updated_at: data?.updated_at ?? null }, 200, origin);
  }

  if (action === 'chat_get') {
    if (!isUuid(body.chat_id)) return jsonResponse({ error: 'Identificador de chat inválido.' }, 400, origin);
    const { data: chat, error: chatError } = await userClient.from('ai_chats')
      .select('id, provider, title, model_id, reasoning_effort, created_at, updated_at, last_message_at')
      .eq('id', body.chat_id).maybeSingle();
    if (chatError) return safeDbError(chatError, 400, origin);
    if (!chat) return jsonResponse({ error: 'No se encontró el chat.' }, 404, origin);

    // Earlier pages use the database timestamp and id as a stable cursor.
    const before=body.before as {id?:unknown;created_at?:unknown}|null|undefined;
    if(before!==undefined){
      if(!before || typeof before!=='object' || !isUuid(before.id) || typeof before.created_at!=='string'
        || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|\+00:00)$/.test(before.created_at)
        || !Number.isFinite(Date.parse(before.created_at))) return jsonResponse({error:'Cursor inválido.'},400,origin);
      const {data:page,error}=await userClient.from('ai_chat_messages')
        .select('id, job_id, role, content, created_at, action_request_ids').eq('chat_id',body.chat_id)
        .or(`created_at.lt.${before.created_at},and(created_at.eq.${before.created_at},id.lt.${before.id})`)
        .order('created_at',{ascending:false}).order('id',{ascending:false}).limit(51);
      if(error)return safeDbError(error,400,origin);
      const messages=(page??[]).slice(0,50).reverse();
      const ids=[...new Set(messages.map(m=>m.job_id))];
      const actions=[...new Set(messages.flatMap(m=>Array.isArray(m.action_request_ids)?m.action_request_ids.filter(isUuid):[]))];
      const [jobRows,toolRows,actionRows]=await Promise.all([
        ids.length?userClient.from('ai_jobs').select('id, provider, status, error, created_at, include_business_context, include_project_context, chat_history_count, timings').in('id',ids):Promise.resolve({data:[],error:null}),
        ids.length?userClient.from('ai_tool_calls').select('id, job_id, tool, ok, row_count, error, created_at, deliverable').in('job_id',ids).order('created_at',{ascending:true}):Promise.resolve({data:[],error:null}),
        actions.length?userClient.from('ai_action_requests').select('id, action_key, source, params, draft_content, status:action_state, result, undo, expires_at, executed_at, error, created_at').in('id',actions).neq('action_key','facebook.publish_product'):Promise.resolve({data:[],error:null}),
      ]);
      const failure=jobRows.error??toolRows.error??actionRows.error;
      if(failure)return safeDbError(failure,400,origin);
      const jobs=(jobRows.data??[]).map(j=>({...j,tool_calls:(toolRows.data??[]).filter(t=>t.job_id===j.id)}));
      return jsonResponse({messages,jobs,action_requests:actionRows.data??[],has_older:(page??[]).length>50},200,origin);
    }

    const [{ data: descendingMessages, error: messagesError }, { data: jobs, error: jobsError }] = await Promise.all([
      userClient.from('ai_chat_messages')
        .select('id, job_id, role, content, created_at, action_request_ids')
        .eq('chat_id', body.chat_id).order('created_at', { ascending: false }).order('id', { ascending: false }).limit(101),
      userClient.from('ai_jobs')
        .select('id, provider, status, error, created_at, include_business_context, include_project_context, chat_history_count, timings')
        .eq('chat_id', body.chat_id).order('created_at', { ascending: false }).limit(100),
    ]);
    if (messagesError) return safeDbError(messagesError, 400, origin);
    if (jobsError) return safeDbError(jobsError, 400, origin);
    const jobIds=(jobs??[]).map(job=>job.id);
    const {data:toolCalls,error:toolCallsError}=jobIds.length
      ? await userClient.from('ai_tool_calls').select('id, job_id, tool, ok, row_count, error, created_at, deliverable')
        .in('job_id',jobIds).order('created_at',{ascending:true}).limit(4000)
      : {data:[],error:null};
    if(toolCallsError)return safeDbError(toolCallsError,400,origin);
    const hasOlder=(descendingMessages??[]).length>100;
    const currentMessages=(descendingMessages??[]).slice(0,100);
    const actionRequestIds = [...new Set(currentMessages.flatMap((message) =>
      Array.isArray(message.action_request_ids) ? message.action_request_ids.filter(isUuid) : []))].slice(0, 100);
    let actionRequests: Array<Record<string, unknown>> = [];
    if (actionRequestIds.length) {
      const { data, error } = await userClient.from('ai_action_requests')
        .select('id, action_key, source, params, draft_content, status:action_state, result, undo, expires_at, executed_at, error, created_at')
        .in('id', actionRequestIds).neq('action_key', 'facebook.publish_product');
      if (error) return safeDbError(error, 400, origin);
      actionRequests = data ?? [];
    }
    const toolCallsByJob = new Map<string, Array<Record<string, unknown>>>();
    for (const call of toolCalls ?? []) {
      const existing = toolCallsByJob.get(call.job_id) ?? [];
      existing.push({ id:call.id, tool: call.tool, ok: call.ok, row_count: call.row_count, error: call.error,
        created_at: call.created_at, deliverable:call.deliverable });
      toolCallsByJob.set(call.job_id, existing);
    }
    const jobsWithToolCalls = (jobs ?? []).map((job) => ({ ...job, tool_calls: toolCallsByJob.get(job.id) ?? [] }));
    const activeJob = [...(jobs ?? [])].reverse().find((job) => job.status === 'pending' || job.status === 'processing');
    let stream = null;
    if (activeJob) {
      const { data: streamRow, error: streamError } = await userClient.from('ai_job_stream')
        .select('job_id, seq, text, activity, updated_at')
        .eq('job_id', activeJob.id).maybeSingle();
      if (streamError) return safeDbError(streamError, 400, origin);
      stream = streamRow ?? null;
    }
    return jsonResponse({
      chat,
      messages: currentMessages.reverse(), has_older:hasOlder,
      jobs: jobsWithToolCalls.reverse(),
      action_requests: actionRequests,
      stream,
    }, 200, origin);
  }

  if (action === 'chat_stop') {
    if (!isUuid(body.job_id)) return jsonResponse({ error: 'Identificador de tarea inválido.' }, 400, origin);
    const { data, error } = await userClient.rpc('ai_cancel_job', { p_job_id: body.job_id });
    if (error) return safeDbError(error, 400, origin);
    return jsonResponse({ stopped: data === true }, 200, origin);
  }

  if (action === 'chat_rename') {
    if (!isUuid(body.chat_id) || typeof body.title !== 'string' || body.title.length > 160) {
      return jsonResponse({ error: 'Ingresá un título válido de hasta 80 caracteres.' }, 400, origin);
    }
    const { data, error } = await userClient.rpc('ai_rename_chat', {
      p_chat_id: body.chat_id,
      p_title: body.title,
    });
    if (error) return safeDbError(error, 400, origin);
    return jsonResponse({ title: data }, 200, origin);
  }

  if (action === 'chat_send') {
    const chatId = body.chat_id === undefined || body.chat_id === null
      ? null : typeof body.chat_id === 'string' ? body.chat_id : undefined;
    if (chatId === undefined || (chatId !== null && !isUuid(chatId)) || !isUuid(body.idempotency_key)
      || typeof body.provider !== 'string' || !ALLOWED_PROVIDERS.has(body.provider)
      || typeof body.input !== 'string' || body.input.trim().length === 0 || body.input.length > 8000
      || (body.include_business_context !== undefined && typeof body.include_business_context !== 'boolean')
      || (body.include_project_context !== undefined && typeof body.include_project_context !== 'boolean')
      || (body.model_id !== undefined && body.model_id !== null
        && (typeof body.model_id !== 'string' || !ALLOWED_CODEX_MODELS.has(body.model_id)))
      || (body.reasoning_effort !== undefined && body.reasoning_effort !== null
        && (typeof body.reasoning_effort !== 'string' || !ALLOWED_REASONING_EFFORTS.has(body.reasoning_effort)))) {
      return jsonResponse({ error: 'Elegí un proveedor e ingresá un mensaje de hasta 8000 caracteres.' }, 400, origin);
    }
    const { data, error } = await userClient.rpc('ai_send_chat_message', {
      p_idempotency_key: body.idempotency_key,
      p_provider: body.provider,
      p_input: body.input,
      p_include_business_context: body.include_business_context === true,
      p_include_project_context: body.include_project_context === true,
      p_model_id: typeof body.model_id === 'string' ? body.model_id : null,
      p_reasoning_effort: typeof body.reasoning_effort === 'string' ? body.reasoning_effort : null,
      p_chat_id: chatId,
    });
    if (error) return safeDbError(error, 400, origin);
    return jsonResponse({ chat_id: data.chat_id, job: data.job }, 201, origin);
  }

  if (action === 'get') {
    if (!isUuid(body.job_id)) return jsonResponse({ error: 'Identificador de tarea inválido.' }, 400, origin);
    const { data, error } = await userClient.from('ai_jobs')
      .select('id, provider, task_type, input, output, status, error, created_at, started_at, completed_at, attempt_count, include_business_context, include_project_context, model_id, reasoning_effort')
      .eq('id', body.job_id).maybeSingle();
    if (error) return safeDbError(error, 400, origin);
    if (!data) return jsonResponse({ error: 'No se encontró la tarea.' }, 404, origin);
    return jsonResponse({ job: data }, 200, origin);
  }

  if (action === 'retry') {
    if (!isUuid(body.job_id) || !isUuid(body.idempotency_key)) {
      return jsonResponse({ error: 'Identificador de tarea inválido.' }, 400, origin);
    }
    const { data, error } = await userClient.rpc('ai_retry_job', {
      p_job_id: body.job_id,
      p_idempotency_key: body.idempotency_key,
    });
    if (error) return safeDbError(error, 400, origin);
    return jsonResponse(data ?? {}, 201, origin);
  }

  if (action === 'recent') {
    const serviceClient = createClient(SUPABASE_URL, SUPABASE_ADMIN_KEY, {
      auth: { autoRefreshToken: false, persistSession: false },
      global: { fetch: createSupabaseApiKeyFetch(SUPABASE_ADMIN_KEY) },
    });
    const { error: retentionError } = await serviceClient.rpc('ai_apply_history_retention', { p_owner: user.id });
    if (retentionError) return safeDbError(retentionError, 400, origin);
    if (body.limit !== undefined || body.before !== undefined) {
      const limit = body.limit === undefined ? 10 : body.limit;
      const before = body.before;
      if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 10 || limit > 50) {
        return jsonResponse({ error: 'El límite debe estar entre 10 y 50.' }, 400, origin);
      }
      if (before !== undefined && before !== null
        && (typeof before !== 'object' || Array.isArray(before)
          || typeof (before as Record<string, unknown>).created_at !== 'string'
          || Number.isNaN(Date.parse((before as Record<string, string>).created_at))
          || !isUuid((before as Record<string, unknown>).id))) {
        return jsonResponse({ error: 'El cursor de tareas no es válido.' }, 400, origin);
      }
      const cursor = before && typeof before === 'object' ? before as { created_at: string; id: string } : null;
      const { data, error } = await userClient.rpc('ai_recent_task_page', {
        p_limit: limit,
        p_before_created_at: cursor?.created_at ?? null,
        p_before_id: cursor?.id ?? null,
      });
      if (error) return safeDbError(error, 400, origin);
      return jsonResponse(data ?? {}, 200, origin);
    }
    const { data, error } = await userClient.from('ai_jobs')
      .select('id, provider, task_type, input, output, status, error, created_at, started_at, completed_at, attempt_count, include_business_context, include_project_context, model_id, reasoning_effort')
      .in('task_type', ['text_generation', 'fb_copywriting', 'fb_photo_review']).is('chat_id', null)
      .order('created_at', { ascending: false }).limit(10);
    if (error) return safeDbError(error, 400, origin);
    const { data: organizeJobs, error: organizeError } = await userClient.from('ai_jobs')
      .select('id, provider, task_type, input, output, status, error, created_at, started_at, completed_at, attempt_count, include_business_context, include_project_context, model_id, reasoning_effort')
      .eq('task_type', 'knowledge_organize').is('chat_id', null)
      .order('created_at', { ascending: false }).limit(50);
    if (organizeError) return safeDbError(organizeError, 400, origin);
    const { count, error: countError } = await serviceClient.from('ai_jobs')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', user.id).in('task_type', ['text_generation', 'fb_copywriting', 'fb_photo_review']).is('chat_id', null)
      .in('status', ['completed', 'failed']);
    if (countError) return safeDbError(countError, 400, origin);
    return jsonResponse({ jobs: data ?? [], knowledge_organize_jobs: organizeJobs ?? [], finished_task_count: count ?? 0 }, 200, origin);
  }

  if (action === 'status') {
    const adminClient = createClient(SUPABASE_URL, SUPABASE_ADMIN_KEY, {
      auth: { autoRefreshToken: false, persistSession: false },
      global: { fetch: createSupabaseApiKeyFetch(SUPABASE_ADMIN_KEY) },
    });
    const security = await codexSecurityForOwner(adminClient, user.id);
    const { data: device, error: deviceError } = await userClient.from('ai_bridge_devices')
      .select('id, name, state, last_seen_at, created_at')
      .is('revoked_at', null).order('created_at', { ascending: false }).limit(1).maybeSingle();
    if (deviceError) return safeDbError(deviceError, 400, origin);
    if (device) {
      const lastSeenAt = device.last_seen_at ?? null;
      const online = Boolean(lastSeenAt && Date.now() - Date.parse(lastSeenAt) < 180_000);
        const { data: codexUsage } = await userClient.from('ai_bridge_codex_usage')
          .select('report, checked_at').eq('device_id', device.id).maybeSingle();
        const { data: control } = await userClient.from('ai_bridge_control')
          .select('report, reported_at, profile, auto_update, command_pending')
          .eq('device_id', device.id).maybeSingle();
      return jsonResponse({
        state: online ? device.state : 'offline',
        last_seen_at: lastSeenAt,
        device: { id: device.id, name: device.name },
        paired: true,
        legacy: false,
        security,
        codex_usage: codexUsage ?? null,
          control: control ? { ...control.report, reportedAt: control.reported_at,
            profile: control.profile, autoUpdate: control.auto_update, pending: control.command_pending } : null,
      }, 200, origin);
    }

    const { data: deviceHistory, error: historyError } = await userClient.from('ai_bridge_devices')
      .select('id').limit(1).maybeSingle();
    if (historyError) return safeDbError(historyError, 400, origin);

    if (!deviceHistory && user.id === AI_BRIDGE_OWNER_UID && AI_BRIDGE_TOKEN.length >= 32) {
      const { data: legacyWorker, error: legacyError } = await userClient.from('ai_bridge_workers')
        .select('state, last_seen_at').maybeSingle();
      if (legacyError) return safeDbError(legacyError, 400, origin);
      const lastSeenAt = legacyWorker?.last_seen_at ?? null;
      const online = Boolean(lastSeenAt && Date.now() - Date.parse(lastSeenAt) < 60_000);
      return jsonResponse({
        state: online ? (legacyWorker?.state ?? 'idle') : 'offline',
        last_seen_at: lastSeenAt,
        device: null,
        paired: false,
        legacy: true,
        security,
      }, 200, origin);
    }

    return jsonResponse({ state: 'offline', last_seen_at: null, device: null, paired: false, legacy: false, security }, 200, origin);
  }

  return jsonResponse({ error: 'Operación no permitida.' }, 400, origin);
}, SUPABASE_ADMIN_KEY_MODE));
