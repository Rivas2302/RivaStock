import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

const migration = await readFile(new URL('../supabase/migrations/20270101191603_omni_delivery_followup_context.sql', import.meta.url), 'utf8');
const owner='00000000-0000-0000-0000-000000000001';
const other='00000000-0000-0000-0000-000000000002';
const conversation='00000000-0000-0000-0000-000000000003';
const worker='00000000-0000-0000-0000-000000000004';
const suggestion='00000000-0000-0000-0000-000000000005';
const product='00000000-0000-0000-0000-000000000006';
const question='Puedo pasar a retirarlo o hacen envios?';

async function fixture() {
  const db=new PGlite();
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE SCHEMA extensions;
    CREATE TABLE omni_settings(owner_uid uuid,agent_full_stock boolean,auto_reply_enabled boolean,agent_fallback text);
    CREATE TABLE omni_conversations(id uuid,owner_uid uuid,control text,version bigint);
    CREATE TABLE omni_messages(id uuid DEFAULT gen_random_uuid(),owner_uid uuid,conversation_id uuid,
      direction text,status text,body text,occurred_at timestamptz);
    CREATE TABLE products(id uuid,user_id uuid,name text,catalog_only boolean,stock integer,category text,description text);
    CREATE TABLE omni_suggestions(id uuid,owner_uid uuid,conversation_id uuid,worker_id uuid,status text,
      lease_until timestamptz,version bigint,sources jsonb,answer text);
    CREATE FUNCTION omni_agent_normalize(t text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
      SELECT btrim(regexp_replace(translate(lower(coalesce(t,'')),'áéíóúüñ','aeiouun'),'[^a-z0-9]+',' ','g'))
    $$;
    CREATE FUNCTION ai_omni_pending_question(o uuid,c uuid) RETURNS text LANGUAGE sql STABLE AS $$
      SELECT body FROM omni_messages WHERE owner_uid=o AND conversation_id=c AND direction='incoming'
      ORDER BY occurred_at DESC,id DESC LIMIT 1
    $$;
    CREATE FUNCTION omni_suggestion_context_v2(o uuid,w uuid,i uuid,p jsonb) RETURNS jsonb LANGUAGE sql AS $$
      SELECT jsonb_build_object('products','[]'::jsonb,
        'rules',jsonb_build_array(p->>'original_question'),'task_state','{"existing":true}'::jsonb)
    $$;
    CREATE FUNCTION ai_omni_stock_page(o uuid,q text,c uuid) RETURNS jsonb LANGUAGE sql AS $$
      SELECT jsonb_build_object('stockQuery',q,'products',coalesce((
        SELECT jsonb_agg(jsonb_build_object('id',id,'name',name)) FROM products
        WHERE user_id=o AND q LIKE 'quiero ver %'),'[]'::jsonb))
    $$;
    CREATE FUNCTION omni_suggestion_worker(a text,o uuid,w uuid,i uuid,p jsonb) RETURNS jsonb LANGUAGE plpgsql AS $$
    BEGIN
      IF a NOT IN ('fail','complete') THEN RETURN NULL; END IF;
      UPDATE omni_suggestions SET status='ready',answer=coalesce(p->>'answer',(SELECT agent_fallback FROM omni_settings WHERE owner_uid=o))
        WHERE id=i AND owner_uid=o AND worker_id=w AND status='processing';
      RETURN '{"ok":true}'::jsonb;
    END $$;
  `);
  await db.exec(migration);
  await db.exec(`
    INSERT INTO omni_settings VALUES ('${owner}',true,true,'¿Podés contarme un poco más sobre lo que necesitás?');
    INSERT INTO omni_conversations VALUES ('${conversation}','${owner}','suggest',1);
    INSERT INTO products VALUES ('${product}','${owner}','Maquina de bóxeo musical + guantes de  box',false,1,'Juguetes','');
    INSERT INTO omni_suggestions VALUES ('${suggestion}','${owner}','${conversation}','${worker}','processing',now()+interval '1 hour',1,'{}',null);
    INSERT INTO omni_messages(owner_uid,conversation_id,direction,status,body,occurred_at) VALUES
      ('${owner}','${conversation}','incoming','received','Me interesa la maquina de boxeo',now()-interval '26 minutes'),
      ('${owner}','${conversation}','outgoing','read',E'¡Dale! Está disponible.\\nMaquina de bóxeo musical + guantes de  box · $60.000',now()-interval '25 minutes'),
      ('${owner}','${conversation}','incoming','received','${question}',now()-interval '1 minute');
  `);
  return db;
}
async function scalar(db,sql,params=[]) { return (await db.query(sql,params)).rows[0].value; }

test('delivery follow-up keeps the selected item and existing policy context',async()=>{
  const db=await fixture();
  try {
    await db.exec(`INSERT INTO products VALUES ('00000000-0000-0000-0000-000000000008','${owner}','Marcadores de colores',false,1,'Librería','')`);
    const selected=await scalar(db,'SELECT omni_delivery_followup_product($1,$2,$3) value',[owner,conversation,question]);
    assert.equal(selected.id,product);
    const result=await scalar(db,'SELECT omni_suggestion_context_v2($1,$2,$3,$4) value',
      [owner,worker,suggestion,JSON.stringify({question,original_question:question})]);
    assert.equal(result.products[0].id,product);
    assert.equal(result.products.length,1);
    const saved=await scalar(db,'SELECT sources value FROM omni_suggestions WHERE id=$1',[suggestion]);
    assert.deepEqual(saved.products.map(p=>p.id),[product]);
    assert.equal(result.task_state.existing,true);
    assert.equal(result.task_state.producto_seleccionado,selected.nombre);
    assert.deepEqual(result.rules,[question]);
    await scalar(db,'SELECT omni_suggestion_worker($1,$2,$3,$4,$5) value',['fail',owner,worker,suggestion,'{}']);
    const answer=await scalar(db,'SELECT answer value FROM omni_suggestions WHERE id=$1',[suggestion]);
    assert.match(answer,/Maquina de bóxeo/);
    assert.match(answer,/retiro o envío/);
  } finally { await db.close(); }
});

test('does not reuse a different topic, another owner, stale or ambiguous selections',async()=>{
  const db=await fixture();
  try {
    const resolve=(o,q)=>scalar(db,'SELECT omni_delivery_followup_product($1,$2,$3) value',[o,conversation,q]);
    assert.equal(await resolve(other,question),null);
    assert.equal(await resolve(owner,'Puedo retirar el auricular?'),null);
    await db.exec(`INSERT INTO products VALUES ('00000000-0000-0000-0000-000000000007','${owner}','Maquina de boxeo musical + guantes de box',false,1,'Juguetes','')`);
    assert.equal(await resolve(owner,question),null);
    await db.exec("DELETE FROM products WHERE id='00000000-0000-0000-0000-000000000007'");
    await db.exec("UPDATE omni_messages SET occurred_at=occurred_at-interval '2 days'");
    assert.equal(await resolve(owner,question),null);
  } finally { await db.close(); }
});

test('a successful answer and an unverified previous outbound are left alone',async()=>{
  const db=await fixture();
  try {
    await scalar(db,'SELECT omni_suggestion_worker($1,$2,$3,$4,$5) value',
      ['complete',owner,worker,suggestion,JSON.stringify({answer:'Podés retirarlo por el local.'})]);
    assert.equal(await scalar(db,'SELECT answer value FROM omni_suggestions WHERE id=$1',[suggestion]),'Podés retirarlo por el local.');
    await db.exec("UPDATE omni_messages SET status='failed' WHERE direction='outgoing'");
    assert.equal(await scalar(db,'SELECT omni_delivery_followup_product($1,$2,$3) value',[owner,conversation,question]),null);
  } finally { await db.close(); }
});

test('a repeated question can recover the useful reply before the configured fallback',async()=>{
  const db=await fixture();
  try {
    await db.exec(`
      INSERT INTO omni_messages(owner_uid,conversation_id,direction,status,body,occurred_at) VALUES
        ('${owner}','${conversation}','outgoing','read','¿Podés contarme un poco más sobre lo que necesitás?',now()-interval '30 seconds'),
        ('${owner}','${conversation}','incoming','received','${question}',now()-interval '5 seconds');
    `);
    const selected=await scalar(db,'SELECT omni_delivery_followup_product($1,$2,$3) value',[owner,conversation,question]);
    assert.equal(selected.id,product);
    await db.exec("UPDATE omni_messages SET body='Voy a revisar otro tema' WHERE direction='outgoing' AND occurred_at>now()-interval '40 seconds'");
    assert.equal(await scalar(db,'SELECT omni_delivery_followup_product($1,$2,$3) value',[owner,conversation,question]),null);
  } finally { await db.close(); }
});
