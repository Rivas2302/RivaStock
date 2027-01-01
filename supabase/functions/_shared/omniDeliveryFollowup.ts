import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2';

const normalize = (value: string) => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const deliveryWords = new Set(('a al ahi aca ahora antes bien como de del el en envio envios enviar enviarlo enviarla enviarme envian es hace hacen hasta la las lo los mandan mandarlo mandarla me mi o para pasar paso poder podemos podria podrian podes puede pueden puedo que recoger recogida retirar retirarlo retirarla retirarlos retirarlas retiro si te un una y ustedes').split(' '));
const deliveryCue = /\b(retiro|retirar|retirarlo|retirarla|retirarlos|retirarlas|pasar|paso|recoger|envio|envios|enviar|enviarlo|enviarla|enviarme|envian|mandarlo|mandarla|mandan)\b/;
export const defaultFallback = '¿Podés contarme un poco más sobre lo que necesitás?';

export function isDeliveryFollowup(question: string): boolean {
  const q=normalize(question);
  return !!q && q.length<=200 && deliveryCue.test(q) && q.split(' ').every(word=>deliveryWords.has(word));
}

export function selectedFromReply(previous: string, reply: string, candidates: Array<{id:string;name:string}>) {
  const input=normalize(previous);
  const subject=input.replace(/^(hola |buenas )?(me interesa|me interesan|me gustaria|quiero|busco|necesito|tenes|tienen) (la |el |los |las |un |una |unos |unas )?/, '');
  if(subject===input || subject.length<4 || reply.length>600) return null;
  const outgoing=' '+normalize(reply)+' ';
  const matches=candidates.filter(p=>{
    const name=normalize(p.name);
    return name.length>=4 && (' '+name+' ').includes(' '+subject+' ') && outgoing.includes(' '+name+' ');
  });
  return matches.length===1 ? matches[0] : null;
}

type Turn = {id:string;conversation_id:string;version:number;sources:Record<string,unknown>};
type Selection = {turn:Turn; product:{id:string;name:string}; fallback:string; auto:boolean; question:string};

export async function deliverySelection(db:SupabaseClient,owner:string,worker:string,id:string):Promise<Selection|null> {
  const {data:turn,error:turnError}=await db.from('omni_suggestions').select('id,conversation_id,version,sources')
    .eq('id',id).eq('owner_uid',owner).eq('worker_id',worker).eq('status','processing')
    .gt('lease_until',new Date().toISOString()).maybeSingle();
  if(turnError || !turn) return null;
  const {data:conversation}=await db.from('omni_conversations').select('version,control')
    .eq('id',turn.conversation_id).eq('owner_uid',owner).maybeSingle();
  if(!conversation || conversation.control!=='suggest' || conversation.version!==turn.version) return null;
  const {data:settings}=await db.from('omni_settings').select('agent_full_stock,auto_reply_enabled,agent_fallback')
    .eq('owner_uid',owner).maybeSingle();
  if(!settings?.agent_full_stock) return null;
  const messages=()=>db.from('omni_messages').select('id,body,occurred_at,direction,status')
    .eq('owner_uid',owner).eq('conversation_id',turn.conversation_id).neq('status','deleted');
  const {data:incoming}=await messages().eq('direction','incoming').not('body','is',null)
    .order('occurred_at',{ascending:false}).order('id',{ascending:false}).limit(1).maybeSingle();
  if(!incoming || !isDeliveryFollowup(incoming.body) || Date.now()-Date.parse(incoming.occurred_at)>86400000) return null;
  const {data:pending,error:pendingError}=await db.rpc('ai_omni_pending_question',{p_owner:owner,p_conversation:turn.conversation_id});
  if(pendingError || typeof pending!=='string' || normalize(pending)!==normalize(incoming.body)) return null;
  const {data:out}=await messages().eq('direction','outgoing').in('status',['sent','delivered','read'])
    .not('body','is',null).lt('occurred_at',incoming.occurred_at)
    .order('occurred_at',{ascending:false}).order('id',{ascending:false}).limit(1).maybeSingle();
  if(!out || Date.parse(incoming.occurred_at)-Date.parse(out.occurred_at)>86400000) return null;
  const {data:previous}=await messages().eq('direction','incoming').not('body','is',null)
    .lt('occurred_at',out.occurred_at).order('occurred_at',{ascending:false}).order('id',{ascending:false}).limit(1).maybeSingle();
  if(!previous || Date.parse(out.occurred_at)-Date.parse(previous.occurred_at)>86400000) return null;
  const fallback=settings.agent_fallback ?? defaultFallback;
  let reply=out, prior=previous;
  if(out.body===fallback) {
    if(normalize(previous.body)!==normalize(incoming.body)) return null;
    const {data:useful}=await messages().eq('direction','outgoing').in('status',['sent','delivered','read'])
      .not('body','is',null).lt('occurred_at',previous.occurred_at)
      .order('occurred_at',{ascending:false}).order('id',{ascending:false}).limit(1).maybeSingle();
    if(!useful || Date.parse(incoming.occurred_at)-Date.parse(useful.occurred_at)>86400000) return null;
    const {data:before}=await messages().eq('direction','incoming').not('body','is',null)
      .lt('occurred_at',useful.occurred_at).order('occurred_at',{ascending:false}).order('id',{ascending:false}).limit(1).maybeSingle();
    if(!before) return null;
    reply=useful; prior=before;
  }
  const subject=normalize(prior.body).replace(/^(hola |buenas )?(me interesa|me interesan|me gustaria|quiero|busco|necesito|tenes|tienen) (la |el |los |las |un |una |unos |unas )?/, '');
  if(subject===normalize(prior.body) || subject.length<4) return null;
  const {data:page,error:pageError}=await db.rpc('ai_omni_stock_page',{
    p_owner:owner,p_question:'quiero ver '+subject,p_conversation:turn.conversation_id});
  if(pageError || !Array.isArray(page?.products)) return null;
  const candidates=page.products.filter((p:Record<string,unknown>):p is {id:string;name:string}=>
    typeof p?.id==='string' && typeof p?.name==='string');
  const product=selectedFromReply(prior.body,reply.body,candidates);
  return product ? {turn,product,fallback,auto:settings.auto_reply_enabled===true,question:incoming.body} : null;
}

export async function deliveryFailureAnswer(db:SupabaseClient,owner:string,selection:Selection|null):Promise<string|null> {
  if(!selection?.auto) return null;
  const {data,error}=await db.rpc('ai_omni_verified_local_delivery',{
    p_owner:owner,p_conversation:selection.turn.conversation_id,p_question:selection.question});
  if(error || data) return null;
  return 'Sobre '+selection.product.name+', ¿de qué localidad sos? Así podemos confirmarte las opciones de retiro o envío.';
}

export async function addDeliveryContext(db:SupabaseClient,owner:string,worker:string,id:string,data:Record<string,unknown>|null) {
  if(!data) return data;
  const selection=await deliverySelection(db,owner,worker,id);
  if(!selection) return data;
  const {turn,product}=selection;
  const {data:page,error}=await db.rpc('ai_omni_stock_page',{
    p_owner:owner,p_question:'quiero ver '+product.name,p_conversation:turn.conversation_id});
  if(error || !Array.isArray(page?.products)) return data;
  const entry=page.products.find((p:Record<string,unknown>)=>p?.id===product.id);
  const {data:current}=await db.from('products').select('id,category,description,stock,catalog_only')
    .eq('user_id',owner).eq('id',product.id).maybeSingle();
  const products=entry && current && current.stock>0 && !current.catalog_only
    ? [{...entry,category:(current.category??'').slice(0,100),description:(current.description??'').slice(0,600)}] : [];
  const sources={...(turn.sources??{}),products};
  if('stockQuery' in sources) Object.assign(sources,{stockQuery:page.stockQuery??null,stockSeen:products.map(p=>p.id)});
  const {data:saved,error:saveError}=await db.from('omni_suggestions').update({sources})
    .eq('id',id).eq('owner_uid',owner).eq('worker_id',worker).eq('version',turn.version)
    .eq('status','processing').gt('lease_until',new Date().toISOString()).select('id').maybeSingle();
  if(saveError || !saved) return data;
  const state=data.task_state && typeof data.task_state==='object' && !Array.isArray(data.task_state)
    ? {...data.task_state as Record<string,unknown>} : {};
  delete state.search_notice;
  return {...data,products,task_state:{...state,producto_seleccionado:product.name,
    seguimiento_entrega:'El cliente pregunta por retiro o envío de este producto. Usá las políticas aprobadas. Si faltan datos, pedí solo los necesarios para confirmar las opciones. No confirmes un envío o retiro sin evidencia.'}};
}

export async function preserveDeliveryFallback(db:SupabaseClient,owner:string,selection:Selection|null) {
  if(!selection?.auto) return;
  const {turn,product,fallback}=selection;
  const {data:conversation}=await db.from('omni_conversations').select('version,control')
    .eq('id',turn.conversation_id).eq('owner_uid',owner).maybeSingle();
  if(!conversation || conversation.control!=='suggest' || conversation.version!==turn.version) return;
  await db.from('omni_suggestions').update({answer:'Sobre '+product.name+
    ', ¿de qué localidad sos? Así podemos confirmarte las opciones de retiro o envío.'})
    .eq('id',turn.id).eq('owner_uid',owner).eq('version',turn.version).eq('status','ready').eq('answer',fallback);
}
