import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setTimeout as wait } from 'node:timers/promises';
import { PGlite } from '@electric-sql/pglite';
import { runOmnichannelLoop } from '../tools/rivastock-ai-bridge/src/omnichannel/loop.ts';
import { semanticTestProvider } from '../tools/rivastock-ai-bridge/test/semantic-test-provider.ts';

test('unified SQL context preserves current prices and refreshes context across turns', async () => {
  const db = new PGlite();
  const owner='10000000-0000-4000-8000-000000000001', worker='20000000-0000-4000-8000-000000000001';
  const product='41111111-1111-4111-8111-111111111111', chat='30000000-0000-4000-8000-000000000001';
  const ids=['60000000-0000-4000-8000-000000000001','60000000-0000-4000-8000-000000000002'];
  const q=async(sql,args=[]) => (await db.query(sql,args)).rows;
  const read=name=>readFile(new URL('../supabase/migrations/'+name,import.meta.url),'utf8');
  function section(sql,begin,end) {
    // Git can check out SQL with CRLF on Windows.
    sql=sql.replace(/\r\n/g,'\n');
    const from=sql.indexOf(begin), to=sql.indexOf(end,from);
    assert.ok(from>=0 && to>from,'Missing SQL section');
    return sql.slice(from,to+end.length);
  }
  try {
    // Only unrelated knowledge, skill, expiry and stock-search dependencies are fixtures.
    // The context functions and catalog identity wrapper below come from migrations.
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE SCHEMA extensions; CREATE DOMAIN extensions.vector AS text;
      CREATE TABLE ai_bridge_devices(id uuid,user_id uuid,revoked_at timestamptz);
      CREATE TABLE ai_unified_attention(owner_uid uuid,enabled boolean);
      CREATE TABLE omni_settings(owner_uid uuid,suggestions_enabled boolean,agent_full_stock boolean);
      CREATE TABLE omni_conversations(id uuid,owner_uid uuid,control text,version int);
      CREATE TABLE omni_suggestions(id uuid,owner_uid uuid,worker_id uuid,status text,lease_until timestamptz,
        conversation_id uuid,version int,sources jsonb,created_at timestamptz DEFAULT now());
      CREATE TABLE omni_outbox(owner_uid uuid,auto_suggestion_id uuid,request_key uuid,status text,
        conversation_id uuid,created_at timestamptz);
      CREATE TABLE products(id uuid PRIMARY KEY,user_id uuid,name text,category text,description text,
        custom_fields jsonb,sale_price numeric,stock int,catalog_only boolean);
      CREATE TABLE ai_document_source_grants(owner_uid uuid,destination text,document_id uuid,version_id uuid);
      CREATE TABLE knowledge_documents(user_id uuid,id uuid,status text,rag_enabled boolean,index_status text,
        published_version_id uuid,indexed_version_id uuid);
      CREATE TABLE ai_teaching_assignments(owner_uid uuid,destination text,teaching_id uuid,version_id uuid);
      CREATE TABLE ai_skill_bindings(owner_uid uuid,destination text);
      CREATE TABLE fixture_state(state jsonb);
      INSERT INTO fixture_state VALUES(NULL);
      CREATE FUNCTION ai_omni_task_state(uuid,uuid) RETURNS jsonb LANGUAGE sql AS $$ SELECT state FROM fixture_state $$;
      CREATE FUNCTION ai_teaching_rules(uuid,text) RETURNS jsonb LANGUAGE sql AS $$ SELECT '[]'::jsonb $$;
      CREATE FUNCTION ai_skill_select(uuid,text,text,extensions.vector) RETURNS jsonb LANGUAGE sql AS $$ SELECT '[]'::jsonb $$;
      CREATE FUNCTION ai_teaching_expire(uuid) RETURNS void LANGUAGE sql AS $$ SELECT $$;
      CREATE FUNCTION omni_outbox_claim(uuid,uuid) RETURNS jsonb LANGUAGE sql AS $$ SELECT NULL::jsonb $$;
      CREATE FUNCTION omni_suggestion_context_legacy_v2(uuid,uuid,uuid,jsonb) RETURNS jsonb LANGUAGE sql AS $$ SELECT NULL::jsonb $$;
      CREATE FUNCTION knowledge_match_chunks(uuid,extensions.vector,text,int,jsonb,text)
        RETURNS TABLE(document_id uuid,version_id uuid,title text,section_path text,content text,
          score real,text_rank real,similarity real) LANGUAGE sql AS $$
          SELECT NULL::uuid,NULL::uuid,NULL::text,NULL::text,NULL::text,NULL::real,NULL::real,NULL::real WHERE false $$;
      INSERT INTO ai_bridge_devices VALUES('${worker}','${owner}',NULL);
      INSERT INTO ai_unified_attention VALUES('${owner}',true);
      INSERT INTO omni_settings VALUES('${owner}',true,true);
      INSERT INTO omni_conversations VALUES('${chat}','${owner}','suggest',1);
      INSERT INTO products VALUES('${product}','${owner}','Auricular S20 Rosa','Audio','Bluetooth',NULL,21900,1,false);
    `);
    const stock=await read('20261228013319_omni_agent_stock_training.sql');
    await db.exec(section(stock,'CREATE FUNCTION public.omni_agent_price(', '$$;'));
    await db.exec(`CREATE FUNCTION ai_omni_stock_page(uuid,text,uuid) RETURNS jsonb LANGUAGE sql AS $$
      SELECT jsonb_build_object('stockQuery',$2,'products',jsonb_build_array(jsonb_build_object(
        'id',id,'name',name,'price',sale_price,'availability','in_stock')),
        'answer','Te puedo ofrecer estas opciones:'||chr(10)||'• '||name||' · $ '||
          omni_agent_price(sale_price)||' (disponible)') FROM products WHERE user_id=$1 AND stock>0 $$;`);
    const unified=await read('20261228210000_ai_document_source_grants.sql');
    await db.exec(section(unified,'CREATE OR REPLACE FUNCTION public.omni_suggestion_context_v2(', 'END $$;'));
    const skills=await read('20261228218000_ai_versioned_skills.sql');
    await db.exec(section(skills,'ALTER FUNCTION public.omni_suggestion_context_v2(uuid,uuid,uuid,jsonb)', 
      'RETURN result||jsonb_build_object(\'skills\',skills);\nEND $$;'));
    const variants=await read('20261228160000_product_variants.sql');
    await db.exec(variants.slice(0,variants.indexOf('REVOKE ALL ON FUNCTION public.public_product_variant')));
    await db.exec(await read('20261228228000_ai_catalog_price_identity.sql'));
    const expiry=await read('20261228233000_ai_teaching_expiration.sql');
    await db.exec(section(expiry,'ALTER FUNCTION public.omni_suggestion_context_v2(uuid,uuid,uuid,jsonb) RENAME TO',
      'RETURN omni_suggestion_context_before_expiration(p_owner,p_worker,p_id,p_payload);\nEND $$;'));
    for (const id of ids) await q("INSERT INTO omni_suggestions(id,owner_uid,worker_id,status,lease_until,conversation_id,version,sources) VALUES($1,$2,$3,'processing',now()+interval '1 hour',$4,1,'{}')",
      [id,owner,worker,chat]);
    const question='¿Cuánto sale el Auricular S20 Rosa?';
    const tasks=ids.map(id=>({id,question,history:[],model:'codex-luna'}));
    const results=[], contexts=[], errors=[];
    let calls=0, active=false;
    async function transport(_url,init) {
      const body=JSON.parse(init.body); let data=null;
      try {
        switch(body.action) {
          case 'claim': {
            const task=active ? null : tasks.shift();
            if(task){active=true;data=task;}
            break;
          }
          case 'context': {
            data=(await q('SELECT omni_suggestion_context_v2($1,$2,$3,$4::jsonb) r',
              [owner,worker,body.id,JSON.stringify(body)]))[0].r;
            data={...data,semantic_plan:body.semantic_plan};
            contexts.push(data);
            break;
          }
          case 'complete': case 'fail':
            results.push(body); active=false; data={ok:body.action==='complete'};
            if(results.length===1) await q("UPDATE fixture_state SET state='{\"query\":\"otra consulta\"}'");
            break;
          case 'media_config': data={enabled:false}; break;
          case 'semantic_scope': data={ok:true}; break;
          case 'turn_current': data={current:true}; break;
          case 'memory_v2_read': case 'training_claim': case 'simulation_claim': case 'teaching_media_claim': break;
          default: errors.push('Unexpected action '+body.action);
        }
      } catch(error) { errors.push(String(error)); return Response.json({}, {status:500}); }
      return Response.json({data});
    }
    const deadline=Date.now()+60000;
    await runOmnichannelLoop({endpoint:'https://test.invalid',token:'test',workerId:worker,
      isStopping:()=>results.length===ids.length || Date.now()>deadline,canProcess:()=>true,log:()=>{},
      runtime:{fetch:transport,embedQuery:async()=>Array(384).fill(0),wait:()=>wait(5)},
      generateCodex:semanticTestProvider(async()=>{calls++;return `[[PRODUCTO:${product}]]`;})});
    assert.deepEqual(errors,[]);
    assert.equal(results.length,2);
    assert.equal(contexts[0].task_state.search_notice,'Te puedo ofrecer estas opciones:\n• Auricular S20 Rosa · $ 21.900 (disponible)');
    assert.equal(contexts[1].task_state.query,'otra consulta');
    assert.equal(calls,2);
    assert.equal(results[0].action,'complete');
    assert.equal(results[0].answer,'Auricular S20 Rosa · $21.900');
    assert.equal(results[1].action,'complete');
  } finally { await db.close(); }
});
