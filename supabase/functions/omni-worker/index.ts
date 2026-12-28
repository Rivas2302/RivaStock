import { fetchWorkerMedia } from '../_shared/omniWorkerMedia.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { authorizeWorker, isUuid, jsonResponse, readJsonLimited } from '../_shared/workerAuth.ts';
import { dispatchOutbox } from '../_shared/omniDispatch.ts';
import { ZernioV2 } from '../_shared/zernio.ts';

const url = Deno.env.get('SUPABASE_URL') ?? '';
const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const zernioKey = Deno.env.get('ZERNIO_API_KEY') ?? '';
const db = url && key ? createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } }) : null;

// The authenticated Bridge also drains automatic replies. The outbox claim
// rechecks control, version, channel window and idempotency before dispatch.
async function flushAutomatic(owner: string): Promise<void> {
  if (!db || !zernioKey) return;
  const { data, error } = await db.rpc('omni_auto_prepare', { p_owner: owner });
  if (error || !Array.isArray(data)) return;
  const provider = new ZernioV2(zernioKey);
  for (const row of data) {
    if (!isUuid(row.outbox_id)) continue;
    try { await dispatchOutbox(db, provider, owner, row.outbox_id); }
    catch { /* A claimed send is reconciled by the existing outbox policy. */ }
  }
}

Deno.serve(async (req: Request) => {
  if (req.method !== 'POST' || req.headers.has('origin')) return jsonResponse({ error: 'Acceso denegado' }, 403);
  if (!db) return jsonResponse({ error: 'Sin configurar' }, 503);
  const body = await readJsonLimited(req, 16_384);
  if (!body || !isUuid(body.worker_id) || !['claim','claim_v2','context','complete','fail','media','media_config','memory_read','memory_write','training_claim','training_complete','training_fail'].includes(String(body.action))) {
    return jsonResponse({ error: 'Solicitud inválida' }, 400);
  }
  const owner = await authorizeWorker(req, body, db);
  if (!owner) return jsonResponse({ error: 'Worker inválido' }, 401);
  if (body.action === 'memory_write' && (typeof body.summary !== 'string' || body.summary.length > 3000
    || !Number.isInteger(body.through_count) || Number(body.through_count) < 24 || Number(body.through_count) > 1_000_000_000)) {
    return jsonResponse({ error: 'Solicitud de memoria inválida' }, 400);
  }
  if (body.action === 'media_config') {
    const {data,error}=await db.from('omni_settings').select('agent_multimedia_enabled').eq('owner_uid',owner).maybeSingle();
    return jsonResponse({data:{enabled:!error && data?.agent_multimedia_enabled===true}});
  }
  if (body.action === 'training_claim' || body.action === 'training_complete' || body.action === 'training_fail') {
    if (body.action !== 'training_claim' && !isUuid(body.id)) return jsonResponse({ error: 'Turno inválido' },400);
    if (body.action === 'training_complete' && (typeof body.text !== 'string' || body.text.length > 5000))
      return jsonResponse({ error: 'Enseñanza inválida' },400);
    const { data, error } = await db.rpc('omni_training_worker', {
      p_action: String(body.action).replace('training_',''), p_owner: owner, p_worker: body.worker_id,
      p_id: body.id ?? null, p_text: body.action === 'training_complete' ? body.text : null,
    });
    return error ? jsonResponse({ error: 'No se pudo procesar la enseñanza' },409) : jsonResponse({ data });
  }
  if (body.action !== 'claim' && body.action !== 'claim_v2' && !isUuid(body.id)) return jsonResponse({ error: 'Turno inválido' }, 400);
  if (body.action === 'memory_read' || body.action === 'memory_write') {
    const { data, error } = await db.rpc('omni_agent_conversation_memory', {
      p_action: body.action === 'memory_read' ? 'read' : 'write',
      p_owner: owner,
      p_worker: body.worker_id,
      p_suggestion: body.id,
      p_payload: body.action === 'memory_write' ? { summary: body.summary, throughCount: body.through_count } : {},
    });
    return error ? jsonResponse({ error: 'No se pudo actualizar la memoria' }, 409) : jsonResponse({ data });
  }
  if (body.action === 'media') {
    if (!isUuid(body.message_id) || !Number.isInteger(body.index) || Number(body.index)<0 || Number(body.index)>19)
      return jsonResponse({ error: 'Adjunto inválido' },400);
    const {data:ref,error}=await db.rpc('omni_agent_media_ref',{p_owner:owner,p_worker:body.worker_id,
      p_suggestion:body.id,p_message:body.message_id,p_index:body.index});
    if (error || !ref) return jsonResponse({ error: 'Adjunto no disponible' },404);
    try { return await fetchWorkerMedia(ref,zernioKey); }
    catch { return jsonResponse({ error: 'Adjunto no disponible' },502); }
  }
  if (body.action === 'context' && (body.model !== 'Xenova/multilingual-e5-small' ||
    (body.embedding !== null && (!Array.isArray(body.embedding) || body.embedding.length !== 384
      || body.embedding.some(v => typeof v !== 'number' || !Number.isFinite(v)))))) return jsonResponse({ error: 'Embedding inválido' }, 400);
  if (body.action === 'complete' && (typeof body.answer !== 'string' || body.answer.length > 1000)) {
    return jsonResponse({ error: 'Respuesta inválida' }, 400);
  }
  if (body.action === 'context') {
    const { data, error } = await db.rpc('omni_suggestion_context_v2', {
      p_owner: owner, p_worker: body.worker_id, p_id: body.id,
      p_payload: { embedding: body.embedding, model: body.model, question: typeof body.question === 'string' ? body.question.slice(0,1500) : '' },
    });
    return error ? jsonResponse({ error: 'No se pudo obtener el contexto' },409) : jsonResponse({ data });
  }
  const { data, error } = await db.rpc('omni_suggestion_worker', {
    p_action: body.action, p_owner: owner, p_worker: body.worker_id, p_id: body.id ?? null,
    p_payload: body.action === 'context' ? { embedding: body.embedding, model: body.model, question: typeof body.question === 'string' ? body.question.slice(0,1500) : undefined }
      : body.action === 'complete' ? { answer: body.answer } : {},
  });
  if (error) return jsonResponse({ error: 'No se pudo procesar el turno' }, 409);
  if (body.action === 'claim' || body.action === 'claim_v2' || body.action === 'complete' || body.action === 'fail') {
    const work = flushAutomatic(owner).catch(() => undefined);
    const runtime = (globalThis as unknown as { EdgeRuntime?: { waitUntil: (p: Promise<unknown>) => void } }).EdgeRuntime;
    if (runtime) runtime.waitUntil(work);
    else await work;
  }
  return jsonResponse({ data });
});
