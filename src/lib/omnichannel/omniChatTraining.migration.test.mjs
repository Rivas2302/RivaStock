import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite-pgvector';
import { it } from 'vitest';

it('scopes training and only applies approved rules, including keyword fallback', async () => {
  const db = new PGlite({ extensions: { vector } });
  const q = async (sql, args=[]) => (await db.query(sql,args)).rows;
  const owner='11111111-1111-4111-8111-111111111111';
  const other='22222222-2222-4222-8222-222222222222';
  const worker='33333333-3333-4333-8333-333333333333';
  const cid='44444444-4444-4444-8444-444444444444';
  const sid='55555555-5555-4555-8555-555555555555';
  try {
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE SCHEMA extensions; CREATE EXTENSION vector WITH SCHEMA extensions;
      CREATE TABLE ai_bridge_devices(id uuid primary key,user_id uuid,revoked_at timestamptz);
      CREATE TABLE omni_settings(owner_uid uuid primary key,suggestions_enabled boolean,agent_full_stock boolean);
      CREATE TABLE omni_conversations(id uuid primary key,owner_uid uuid,control text,version bigint);
      CREATE TABLE omni_suggestions(id uuid primary key,owner_uid uuid,conversation_id uuid,worker_id uuid,status text,
        lease_until timestamptz,sources jsonb,version bigint);
      CREATE FUNCTION omni_owner_for(text) RETURNS uuid LANGUAGE sql AS $$ SELECT nullif(current_setting('test.owner',true),'')::uuid $$;
      CREATE FUNCTION knowledge_match_chunks(uuid,extensions.vector,text,integer,jsonb,text)
        RETURNS TABLE(title text,section_path text,content text,score double precision,text_rank real,similarity double precision)
        LANGUAGE sql AS $$ SELECT 'Envíos'::text,'General'::text,'Hay retiro'::text,1::double precision,1::real,NULL::double precision $$;
      CREATE FUNCTION omni_agent_stock_context(uuid,text) RETURNS jsonb LANGUAGE sql AS $$ SELECT '[]'::jsonb $$;
      CREATE FUNCTION omni_agent_stock_page(uuid,text,uuid) RETURNS jsonb LANGUAGE sql AS $$ SELECT NULL::jsonb $$;
      CREATE FUNCTION omni_agent_media_list(uuid,uuid) RETURNS jsonb LANGUAGE sql AS $$ SELECT '[]'::jsonb $$;
    `);
    await db.exec(await readFile(new URL('../../../supabase/migrations/20261228190000_omni_chat_training.sql',import.meta.url),'utf8'));
    await db.exec(`SELECT set_config('test.owner','${owner}',false);
      INSERT INTO ai_bridge_devices VALUES('${worker}','${owner}',NULL);
      INSERT INTO omni_settings VALUES('${owner}',true,true);
      INSERT INTO omni_conversations VALUES('${cid}','${owner}','suggest',1);
      INSERT INTO omni_suggestions VALUES('${sid}','${owner}','${cid}','${worker}','processing',now()+interval '5 minutes','{}',1);`);
    let turns=(await q("select omni_training_manage('submit','Ofrecer retiro') r"))[0].r;
    const id=turns[0].id;
    const claim=(await q("select omni_training_worker('claim',$1,$2) r",[owner,worker]))[0].r;
    assert.equal(claim.id,id);
    assert.equal((await q("select omni_training_worker('claim',$1,$2) r",[owner,worker]))[0].r,null);
    await q("select omni_training_worker('complete',$1,$2,$3,$4)",[owner,worker,id,JSON.stringify({reply:'Entendido',proposal:'Ofrecer retiro'})]);
    let context=(await q("select omni_suggestion_context_v2($1,$2,$3,$4::jsonb) r",[owner,worker,sid,JSON.stringify({embedding:null,model:'Xenova/multilingual-e5-small',question:'retiro'})]))[0].r;
    assert.deepEqual(context.rules,[]);
    assert.equal(context.sources[0].title,'Envíos');
    await q("select omni_training_manage('approve',null,$1)",[id]);
    context=(await q("select omni_suggestion_context_v2($1,$2,$3,$4::jsonb) r",[owner,worker,sid,JSON.stringify({embedding:null,model:'Xenova/multilingual-e5-small',question:'retiro'})]))[0].r;
    assert.deepEqual(context.rules,['Ofrecer retiro']);
    await q("select set_config('test.owner',$1,false)",[other]);
    assert.deepEqual((await q("select omni_training_manage('list') r"))[0].r,[]);
    await assert.rejects(q("select omni_training_manage('archive',null,$1)",[id]));
    await assert.rejects(q("select omni_suggestion_context_v2($1,$2,$3,$4::jsonb)",[other,worker,sid,'{}']));
  } finally { await db.close(); }
},60000);
