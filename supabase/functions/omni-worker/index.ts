import { cleanupTeachingMedia } from '../_shared/teachingMediaCleanup.ts';
import { fetchWorkerMedia } from '../_shared/omniWorkerMedia.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { authorizeWorker, isUuid, jsonResponse, readJsonLimited } from '../_shared/workerAuth.ts';
import { dispatchOutbox } from '../_shared/omniDispatch.ts';
import { ZernioV2 } from '../_shared/zernio.ts';
import { validSemanticPlan } from '../_shared/omniDeliveryFollowup.ts';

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
  const body = await readJsonLimited(req, 65_536);
  if (!body || !isUuid(body.worker_id) || !['claim','claim_v2','context','semantic_scope','complete','fail','media','media_config','memory_read','memory_write','memory_v2_read','memory_v2_write','customer_memory_claim','customer_memory_write','customer_memory_fail','customer_memory_defer','training_claim','training_complete','training_fail','turn_current','simulation_claim','simulation_check','simulation_complete','simulation_fail','teaching_media_claim','teaching_media_complete','teaching_media_fail'].includes(String(body.action))) {
    return jsonResponse({ error: 'Solicitud inválida' }, 400);

  }
  const owner = await authorizeWorker(req, body, db);
  if (owner && String(body.action).startsWith('customer_memory_')) {
    const action=String(body.action).replace('customer_memory_','');
    if (action!=='claim' && (!isUuid(body.conversation_id) || !isUuid(body.token)))
      return jsonResponse({error:'Trabajo inválido'},400);
    if (action==='write' && (!body.result || typeof body.result!=='object' || Array.isArray(body.result)))
      return jsonResponse({error:'Resultado inválido'},400);
    const {data,error}=await db.rpc('omni_memory_worker',{p_action:action,p_owner:owner,p_worker:body.worker_id,
      p_conversation:body.conversation_id??null,p_token:body.token??null,p_result:action==='write'?body.result:{}});
    return error ? jsonResponse({error:'No se pudo procesar la memoria'},409) : jsonResponse({data});
  }
  if (!owner) return jsonResponse({ error: 'Worker inválido' }, 401);

  if ((body.action==='claim' || body.action==='claim_v2') && body.semantic_protocol!==1)
    return jsonResponse({error:'Actualiz� el Bridge para usar la atenci�n sem�ntica.'},409);
  if ((body.action==='claim' || body.action==='claim_v2') && body.catalog_protocol!==1)
    return jsonResponse({error:'Actualiz� el Bridge para validar el cat�logo.'},409);
  if ((body.action==='claim' || body.action==='claim_v2') && body.unified_protocol!==1 && body.unified_protocol!==2) {
    const {data,error}=await db.from('ai_unified_attention').select('owner_uid').eq('owner_uid',owner).maybeSingle();
    if(error || data) return jsonResponse({error:'Actualiz� el Bridge para usar la atenci�n unificada.'},409);
  }
  if(body.action==='turn_current'){
    if(!isUuid(body.id))return jsonResponse({error:'Turno inv�lido'},400);
    const {data,error}=await db.rpc('ai_omni_turn_current',{p_owner:owner,p_worker:body.worker_id,p_id:body.id});
    return error?jsonResponse({error:'No se pudo consultar el turno'},409):jsonResponse({data:{current:data===true}});
  }
  if (String(body.action).startsWith('teaching_media_')) {
    const action=String(body.action).replace('teaching_media_','');
    if(action!=='claim' && !isUuid(body.id)) return jsonResponse({error:'Archivo inv�lido'},400);
    if(action==='complete' && (typeof body.text!=='string'||body.text.length>1200))
      return jsonResponse({error:'Texto inv�lido'},400);
    const {data,error}=await db.rpc('ai_teaching_media_worker',{p_action:action,p_owner:owner,
      p_worker:body.worker_id,p_id:body.id??null,p_text:action==='complete'?body.text:null});
    if(error)return jsonResponse({error:'No se pudo procesar el archivo'},409);
    if(action==='claim' && data){
      const signed=await db.storage.from('ai-teaching-media').createSignedUrl(data.path,120);
      if(signed.error||!signed.data?.signedUrl){
        await db.rpc('ai_teaching_media_worker',{p_action:'fail',p_owner:owner,p_worker:body.worker_id,p_id:data.id});
        return jsonResponse({data:null});
      }
      return jsonResponse({data:{id:data.id,kind:data.kind,url:signed.data.signedUrl}});
    }
    if(action!=='claim'){
      try{await cleanupTeachingMedia(db);}catch{/* Retry during the next cleanup. */}
    }
    return jsonResponse({data});
  }
  if (body.action === 'simulation_claim' || body.action === 'simulation_check' || body.action === 'simulation_complete' || body.action === 'simulation_fail') {
    if (body.action !== 'simulation_claim' && !isUuid(body.id)) return jsonResponse({ error: 'Prueba inv�lida' },400);
    if (body.action === 'simulation_complete' && (!body.result || typeof body.result !== 'object'
      || Array.isArray(body.result) || JSON.stringify(body.result).length > 60000))
      return jsonResponse({ error: 'Resultado inv�lido' },400);
    if (body.action==='simulation_fail' && body.failure_stage!==undefined) {
      if (typeof body.failure_stage!=='string' || !['context_failed','provider_failed','response_unverified','save_failed','cancelled','unknown'].includes(body.failure_stage))
        return jsonResponse({error:'Etapa inv�lida'},400);
      const {data,error}=await db.rpc('ai_teaching_simulation_fail_diagnostic',{
        p_owner:owner,p_worker:body.worker_id,p_id:body.id,p_stage:body.failure_stage,
      });
      return error ? jsonResponse({error:'No se pudo registrar la etapa'},409) : jsonResponse({data});
    }
    const { data, error } = await db.rpc('ai_teaching_simulation_worker', {
      p_action: String(body.action).replace('simulation_',''), p_owner:owner, p_worker:body.worker_id,
      p_id:body.id ?? null, p_result:body.action==='simulation_complete' ? body.result
        : body.action==='simulation_claim' && body.change_protocol===1
          ? {change_protocol:1,destination_review_protocol:body.destination_review_protocol===1?1:null} : null,
    });
    // This branch never calls the external dispatch path.
    return error ? jsonResponse({ error:'No se pudo procesar la prueba' },409) : jsonResponse({data});
  }
  if (body.action === 'memory_write' && (typeof body.summary !== 'string' || body.summary.length > 3000
    || !Number.isInteger(body.through_count) || Number(body.through_count) < 24 || Number(body.through_count) > 1_000_000_000)) {
    return jsonResponse({ error: 'Solicitud de memoria inv�lida' }, 400);
  }
  if (body.action === 'media_config') {
    const {data,error}=await db.from('omni_settings').select('agent_multimedia_enabled').eq('owner_uid',owner).maybeSingle();
    return jsonResponse({data:{enabled:!error && data?.agent_multimedia_enabled===true}});
  }
  if (body.action === 'training_claim' || body.action === 'training_complete' || body.action === 'training_fail') {
    if (body.action !== 'training_claim' && !isUuid(body.id)) return jsonResponse({ error: 'Turno inv�lido' },400);
    if (body.action === 'training_complete' && (typeof body.text !== 'string' || body.text.length > 5000))
      return jsonResponse({ error: 'Ense�anza inv�lida' },400);
    const vision=body.vision_protocol===1;
    const trainingRpc=vision?'ai_training_vision_worker':'omni_training_worker';
    const { data, error } = await db.rpc(trainingRpc, {
      p_action: String(body.action).replace('training_',''), p_owner: owner, p_worker: body.worker_id,
      p_id: body.id ?? null, p_text: body.action === 'training_complete' ? body.text : null,
    });
    if(error)return jsonResponse({error:'No se pudo procesar la ense�anza'},409);
    if(vision && body.action==='training_claim' && data?.image_path){
      const signed=await db.storage.from('ai-teaching-media').createSignedUrl(data.image_path,120);
      if(signed.error||!signed.data?.signedUrl){
        await db.rpc(trainingRpc,{p_action:'fail',p_owner:owner,p_worker:body.worker_id,p_id:data.id,p_text:null});
        return jsonResponse({data:null});
      }
      const {image_path: _privatePath,...turn}=data;
      return jsonResponse({data:{...turn,image_url:signed.data.signedUrl}});
    }
    if(vision && body.action!=='training_claim'){
      try{await cleanupTeachingMedia(db);}catch{/* Cleanup retries automatically. */}
    }
    return jsonResponse({data});
  }
  if (body.action !== 'claim' && body.action !== 'claim_v2' && !isUuid(body.id)) return jsonResponse({ error: 'Turno inv�lido' }, 400);
  if (body.action === 'memory_v2_read' || body.action === 'memory_v2_write') {
    if (body.action === 'memory_v2_write' && (typeof body.token !== 'string' || !/^[a-f0-9]{32}$/.test(body.token)
      || typeof body.summary !== 'string' || body.summary.length > 1200))
      return jsonResponse({ error:'Memoria inv�lida' },400);
    const {data,error}=await db.rpc('ai_conversation_compact',{p_action:body.action==='memory_v2_read'?'read':'write',
      p_owner:owner,p_worker:body.worker_id,p_suggestion:body.id,p_token:body.token??null,p_summary:body.summary??null});
    if (error) return jsonResponse({error:'No se pudo actualizar la memoria'},409);
    if (body.action==='memory_v2_read') {
      const semantic=await db.rpc('ai_omni_semantic_memory',{p_owner:owner,p_worker:body.worker_id,p_id:body.id});
      const customer=await db.rpc('omni_memory_answer_context',{p_owner:owner,p_worker:body.worker_id,p_suggestion:body.id});
      if (customer.error) return jsonResponse({error:'No se pudo leer la memoria del cliente'},409);
      if(semantic.error) return jsonResponse({error:'No se pudo leer la memoria comercial'},409);
      return jsonResponse({data:data?{...data,semantic:semantic.data,customer:customer.data}:null});
    }
    return jsonResponse({data});
  }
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
      return jsonResponse({ error: 'Adjunto inv�lido' },400);
    const {data:ref,error}=await db.rpc('omni_agent_media_ref',{p_owner:owner,p_worker:body.worker_id,
      p_suggestion:body.id,p_message:body.message_id,p_index:body.index});
    if (error || !ref) return jsonResponse({ error: 'Adjunto no disponible' },404);
    try { return await fetchWorkerMedia(ref,zernioKey); }
    catch { return jsonResponse({ error: 'Adjunto no disponible' },502); }
  }
  if (body.action === 'context' && (body.model !== 'Xenova/multilingual-e5-small' ||
    (body.embedding !== null && (!Array.isArray(body.embedding) || body.embedding.length !== 384
      || body.embedding.some(v => typeof v !== 'number' || !Number.isFinite(v)))))) return jsonResponse({ error: 'Embedding inv�lido' }, 400);
  if (body.action === 'complete' && (typeof body.answer !== 'string' || body.answer.length > 1000)) {
    return jsonResponse({ error: 'Respuesta inv�lida' }, 400);
  }
  if (body.action === 'context') {
    if(body.semantic_protocol!==1 || !validSemanticPlan(body.semantic_plan))
      return jsonResponse({error:'Interpretaci�n del turno inv�lida'},400);
    const {data,error}=await db.rpc('ai_omni_semantic_context',{
      p_owner:owner,p_worker:body.worker_id,p_id:body.id,
      p_payload:{embedding:body.embedding,model:body.model,catalog_protocol:body.catalog_protocol,
        question:typeof body.question==='string'?body.question.slice(0,1500):'',
        original_question:typeof body.original_question==='string'?body.original_question.slice(-6000):'',
        unified_protocol:2},p_plan:body.semantic_plan,
    });
    return error?jsonResponse({error:'No se pudo obtener el contexto'},409):jsonResponse({data});
  }
  if(body.action==='semantic_scope'){
    const {data,error}=await db.rpc('ai_omni_semantic_scope',{p_owner:owner,p_worker:body.worker_id,p_id:body.id,p_indexes:body.indexes});
    return error?jsonResponse({error:'No se pudieron verificar las fuentes'},409):jsonResponse({data});
  }
  const finishing=body.action==='complete'||body.action==='fail';
  if(finishing && body.timing && typeof body.timing==='object' && !Array.isArray(body.timing)){
    // Telemetry is best effort and never changes the delivery decision.
    try{await db.rpc('ai_omni_performance_record',{p_owner:owner,p_worker:body.worker_id,p_id:body.id,p_data:body.timing});}
    catch{/* The response must remain available if telemetry is unavailable. */}
  }
  const {data,error}=finishing
    ? await db.rpc('ai_omni_semantic_finish',{p_action:body.action,p_owner:owner,p_worker:body.worker_id,
        p_id:body.id,p_payload:body.action==='complete'?{answer:body.answer}:{}})
    : await db.rpc('omni_suggestion_worker',{p_action:body.action,p_owner:owner,p_worker:body.worker_id,
        p_id:body.id??null,p_payload:{semantic_protocol:1}});
  if (error) return jsonResponse({ error: 'No se pudo procesar el turno' }, 409);
  if (body.action === 'claim' || body.action === 'claim_v2' || body.action === 'complete' || body.action === 'fail') {
    const work = flushAutomatic(owner).catch(() => undefined);
    const runtime = (globalThis as unknown as { EdgeRuntime?: { waitUntil: (p: Promise<unknown>) => void } }).EdgeRuntime;
    if (runtime) runtime.waitUntil(work);
    else await work;
  }
  return jsonResponse({ data });
});

