import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

// No channel adapter is present. The transport below can only invoke local RPCs.
export async function runIsolatedLuna({service,client,owner,worker}) {
  const home=process.env.AI_BRIDGE_CODEX_HOME?.trim()||join(process.env.USERPROFILE||homedir(),'.rivastock-ai-bridge','codex');
  if(!existsSync(home)) return {status:'blocked',reason:'bridge_home_missing'};
  const {runOmnichannelLoop}=await import('../tools/rivastock-ai-bridge/src/omnichannel/loop.ts');
  const {CodexLocalProvider}=await import('../tools/rivastock-ai-bridge/src/providers.ts');
  const {DEFAULT_CODEX_SECURITY}=await import('../tools/rivastock-ai-bridge/src/types.ts');
  const provider=new CodexLocalProvider(process.env.CODEX_CLI_PATH?.trim()||'',home,join(tmpdir(),'rivastock-ai-isolated-luna'));
  async function checked(operation) {
    const {data,error}=await operation;
    if(error) throw new Error('isolated_setup_failed');
    return data;
  }
  try {
    await checked(service.from('omni_settings').upsert({owner_uid:owner,suggestions_enabled:true,
      auto_reply_enabled:false,agent_full_stock:true,agent_multimedia_enabled:false,agent_text_model:'codex-luna'}));
    await checked(client.rpc('ai_unified_attention_manage',{p_enabled:true}));
    await checked(service.from('products').insert({user_id:owner,name:'Auricular S20 Rosa',sale_price:21900,stock:3}));
    const profile='riva-ai-'+randomUUID();
    await checked(service.from('omni_profiles').insert({owner_uid:owner,profile_id:profile}));
    const connection=await checked(service.from('omni_connections').insert({owner_uid:owner,profile_id:profile,
      account_id:randomUUID(),channel:'whatsapp',status:'disconnected'}).select('id').single());
    const chat=await checked(service.from('omni_conversations').insert({owner_uid:owner,connection_id:connection.id,
      external_id:randomUUID(),contact_name:'Cliente aislado',control:'suggest',version:1}).select('id').single());
    const now=Date.now();
    await checked(service.from('omni_messages').insert([
      {owner_uid:owner,conversation_id:chat.id,external_id:randomUUID(),direction:'outgoing',
        body:'¿Querés una foto del S20 Rosa?',status:'sent',occurred_at:new Date(now-60000).toISOString(),updated_at:new Date(now-60000).toISOString()},
      {owner_uid:owner,conversation_id:chat.id,external_id:randomUUID(),direction:'incoming',
        body:'Mandame el S20',status:'received',occurred_at:new Date(now-30000).toISOString(),updated_at:new Date(now-30000).toISOString()}
    ]));
    const suggestion=await checked(service.from('omni_suggestions').insert({owner_uid:owner,conversation_id:chat.id,
      version:1,available_at:new Date(now-1000).toISOString()}).select('id').single());
    let finished=false,providerCalls=0,completedAnswer=null,claimed=false;
    const rpc=async(name,args)=>checked(service.rpc(name,args));
    async function transport(_url,init) {
      const body=JSON.parse(init.body); let data=null;
      try {
        if(body.action==='media_config') data={enabled:false};
        else if(['training_claim','simulation_claim','teaching_media_claim'].includes(body.action)) data=null;
        else if(body.action==='memory_v2_read') data=await rpc('ai_conversation_compact',
          {p_action:'read',p_owner:owner,p_worker:worker,p_suggestion:body.id});
        else if(body.action==='context') data=await rpc('omni_suggestion_context_v2',{
          p_owner:owner,p_worker:worker,p_id:body.id,p_payload:{embedding:body.embedding,model:body.model,
            catalog_protocol:body.catalog_protocol,question:body.question,original_question:body.original_question,
            unified_protocol:body.unified_protocol}});
        else if(['claim','complete','fail'].includes(body.action)){
          if(body.action==='claim' && claimed) data=null;
          else {
            data=await rpc('omni_suggestion_worker',{p_action:body.action,p_owner:owner,p_worker:worker,
              p_id:body.id??null,p_payload:body.action==='complete'?{answer:body.answer}:{}});
            if(body.action==='claim'&&data) {
              assert.equal(data.id,suggestion.id);
              claimed=true;
            }
            if(body.action==='complete'||body.action==='fail'){
              finished=true;
              if(body.action==='complete') completedAnswer=body.answer;
            }
          }
        } else throw new Error('unsupported_action');
        return Response.json({data});
      } catch { return Response.json({}, {status:409}); }
    }
    const deadline=Date.now()+240000;
    await runOmnichannelLoop({endpoint:'http://127.0.0.1/isolated-transport',token:'isolated',workerId:worker,
      isStopping:()=>finished||Date.now()>deadline,canProcess:()=>true,log:()=>{},
      // No remote model download. This smoke uses keyword retrieval without embeddings.
      runtime:{fetch:transport,embedQuery:async()=>null,wait:()=>wait(20)},
      generateCodex:async({prompt,model,signal,effort})=>{
        providerCalls++;
        return (await provider.execute(prompt,signal,'',{model_id:model,reasoning_effort:effort??'xhigh',
          safe_text_only:true,plain_text:true,codex_security:DEFAULT_CODEX_SECURITY})).output;
      }});
    const stored=await checked(service.from('omni_suggestions').select('status,answer').eq('id',suggestion.id).single());
    if(!finished||providerCalls<1||stored.status!=='ready'||stored.answer!==completedAnswer
      || !/\b(?:foto|imagen)\b/i.test(stored.answer??'') || !/s20/i.test(stored.answer??''))
      return {status:'failed',scope:'worker_sql_luna_photo_context'};
    return {status:'passed_isolated_flow',scope:'worker_sql_luna_photo_context'};
  } catch {return {status:'failed',scope:'worker_sql_luna_photo_context',reason:'setup_or_worker_failed'};}
}
