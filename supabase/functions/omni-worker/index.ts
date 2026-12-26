import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { authorizeWorker, isUuid, jsonResponse, readJsonLimited } from '../_shared/workerAuth.ts';

const url = Deno.env.get('SUPABASE_URL') ?? '';
const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const db = url && key ? createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } }) : null;

Deno.serve(async (req: Request) => {
  if (req.method !== 'POST' || req.headers.has('origin')) return jsonResponse({ error: 'Acceso denegado' }, 403);
  if (!db) return jsonResponse({ error: 'Sin configurar' }, 503);
  const body = await readJsonLimited(req, 16_384);
  if (!body || !isUuid(body.worker_id) || !['claim','context','complete','fail'].includes(String(body.action))) {
    return jsonResponse({ error: 'Solicitud inválida' }, 400);
  }
  const owner = await authorizeWorker(req, body, db);
  if (!owner) return jsonResponse({ error: 'Worker inválido' }, 401);
  if (body.action !== 'claim' && !isUuid(body.id)) return jsonResponse({ error: 'Turno inválido' }, 400);
  if (body.action === 'context' && (!Array.isArray(body.embedding) || body.embedding.length !== 384
    || body.embedding.some(v => typeof v !== 'number' || !Number.isFinite(v))
    || body.model !== 'Xenova/multilingual-e5-small')) return jsonResponse({ error: 'Embedding inválido' }, 400);
  if (body.action === 'complete' && (typeof body.answer !== 'string' || body.answer.length > 1000)) {
    return jsonResponse({ error: 'Respuesta inválida' }, 400);
  }
  const { data, error } = await db.rpc('omni_suggestion_worker', {
    p_action: body.action, p_owner: owner, p_worker: body.worker_id, p_id: body.id ?? null,
    p_payload: body.action === 'context' ? { embedding: body.embedding, model: body.model }
      : body.action === 'complete' ? { answer: body.answer } : {},
  });
  if (error) return jsonResponse({ error: 'No se pudo procesar el turno' }, 409);
  return jsonResponse({ data });
});
