import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setTimeout as wait } from 'node:timers/promises';
import { PGlite } from '@electric-sql/pglite';
import { runOmnichannelLoop } from '../tools/rivastock-ai-bridge/src/omnichannel/loop.ts';
import { semanticTestProvider } from '../tools/rivastock-ai-bridge/test/semantic-test-provider.ts';

test('worker, catalog SQL and dispatch guard agree on variant identity and changed prices', async () => {
  const db = new PGlite();
  const owner = '10000000-0000-4000-8000-000000000001', worker = '20000000-0000-4000-8000-000000000001';
  const white = '41111111-1111-4111-8111-111111111111', black = '42222222-2222-4222-8222-222222222222';
  const group = '51111111-1111-4111-8111-111111111111';
  const ids = ['60000000-0000-4000-8000-000000000001','60000000-0000-4000-8000-000000000002',
    '60000000-0000-4000-8000-000000000003','60000000-0000-4000-8000-000000000004'];
  const questions = ['Precio correcto', 'Precio cruzado', 'Precio desactualizado', 'Variante agotada'];
  const q = async (sql, args = []) => (await db.query(sql, args)).rows;
  const read = name => readFile(new URL('../supabase/migrations/' + name, import.meta.url), 'utf8');
  try {
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE TABLE products(user_id uuid,id uuid PRIMARY KEY,name text,custom_fields jsonb,sale_price numeric,
        stock integer DEFAULT 1,catalog_only boolean DEFAULT false,show_in_catalog boolean DEFAULT true);
      CREATE TABLE omni_settings(owner_uid uuid,agent_full_stock boolean);
      CREATE TABLE catalog_config(user_id uuid,enabled boolean,show_prices boolean,show_out_of_stock boolean);
      CREATE TABLE omni_suggestions(owner_uid uuid,id uuid,worker_id uuid,status text,sources jsonb,
        answer text,lease_until timestamptz,available_at timestamptz,conversation_id uuid,PRIMARY KEY(owner_uid,id));
      CREATE TABLE omni_conversations(owner_uid uuid,id uuid);
      CREATE TABLE omni_outbox(owner_uid uuid,id uuid,conversation_id uuid,auto_suggestion_id uuid,status text,error_code text);
      CREATE FUNCTION omni_suggestion_context_v2(uuid,uuid,uuid,jsonb) RETURNS jsonb LANGUAGE sql AS $$
        SELECT jsonb_build_object('sources',jsonb_build_object('documents','[]'::jsonb),'products',
          coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name,'price',sale_price,'category','Hogar',
            'description','','availability','in_stock') ORDER BY name),'[]'::jsonb)) FROM products WHERE user_id=$1
      $$;
      CREATE FUNCTION omni_outbox_claim(uuid,uuid) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{"claimed":true}'::jsonb $$;
      INSERT INTO omni_settings VALUES ('${owner}',true);
      INSERT INTO products(user_id,id,name,custom_fields,sale_price) VALUES
        ('${owner}','${white}','Pava Blanca',jsonb_build_object('__rivastockVariantGroupId','${group}',
          '__rivastockVariantName','Pava','__rivastockVariantAttribute','Color','__rivastockVariantValue','Blanca'),34500),
        ('${owner}','${black}','Pava Negra',jsonb_build_object('__rivastockVariantGroupId','${group}',
          '__rivastockVariantName','Pava','__rivastockVariantAttribute','Color','__rivastockVariantValue','Negra'),41200);
    `);
    const variants = await read('20261228160000_product_variants.sql');
    const end = variants.indexOf('REVOKE ALL ON FUNCTION public.public_product_variant');
    assert.ok(end > 0);
    await db.exec(variants.slice(0, end));
    await db.exec(await read('20261228228000_ai_catalog_price_identity.sql'));
    for (const id of ids) await q("INSERT INTO omni_suggestions(owner_uid,id,status,sources) VALUES($1,$2,'pending','{}')",[owner,id]);
    const tasks = ids.map((id, i) => ({ id, question:questions[i], model:'codex-luna', history:[] }));
    const completed = [];
    const errors = [];
    let active = false;
    const transport = async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      let data = null;
      try {
        switch (body.action) {
          case 'claim': {
            const task = active ? null : tasks.shift();
            if (task) {
              active = true;
              await q("UPDATE omni_suggestions SET status='processing',worker_id=$3 WHERE owner_uid=$1 AND id=$2",[owner,task.id,worker]);
              data = task;
            }
            break;
          }
          case 'context': {
            const row = (await q('SELECT omni_suggestion_context_v2($1,$2,$3,$4::jsonb) r',
              [owner,worker,body.id,JSON.stringify(body)]))[0].r;
            data = { ...row, sources:[], semantic_plan:body.semantic_plan };
            break;
          }
          case 'complete': case 'fail': {
            const status = body.action === 'complete' ? 'ready' : 'failed';
            await q('UPDATE omni_suggestions SET status=$3,answer=$4 WHERE owner_uid=$1 AND id=$2',
              [owner,body.id,status,body.answer ?? null]);
            const row = (await q('SELECT status,answer FROM omni_suggestions WHERE owner_uid=$1 AND id=$2',[owner,body.id]))[0];
            completed.push({ id:body.id, ...row });
            active = false;
            data = { ok:row.status === 'ready' };
            break;
          }
          case 'media_config': data = { enabled:false }; break;
          case 'semantic_scope': data = {ok:true}; break;
          case 'turn_current': data = {current:true}; break;
          case 'memory_v2_read': case 'training_claim': case 'simulation_claim': case 'teaching_media_claim': break;
          default: errors.push('Unexpected action: ' + body.action);
        }
      } catch (error) { errors.push(String(error)); return Response.json({}, {status:500}); }
      return Response.json({data});
    };
    const deadline = Date.now() + 60000;
    await runOmnichannelLoop({ endpoint:'https://test.invalid', token:'test', workerId:worker,
      isStopping:()=>completed.length === ids.length || Date.now()>deadline, canProcess:()=>true, log:()=>{},
      runtime:{fetch:transport,embedQuery:async()=>Array(384).fill(0),wait:()=>wait(5)},
      generateCodex:semanticTestProvider(async ({prompt}) => {
        const crossed = prompt.includes('PREGUNTA ACTUAL: Precio cruzado');
        if (prompt.includes('PREGUNTA ACTUAL: Precio desactualizado'))
          await q('UPDATE products SET sale_price=35000 WHERE id=$1',[white]);
        if (prompt.includes('PREGUNTA ACTUAL: Variante agotada'))
          await q('UPDATE products SET stock=0 WHERE id=$1',[white]);
        return JSON.stringify({message:(crossed ? 'Pava Blanca sale ' : '') + `[[PRODUCTO:${crossed ? black : white}]]`});
      }),
    });
    assert.deepEqual(errors, []);
    assert.equal(completed.length, ids.length);
    const byId = new Map(completed.map(row => [row.id,row]));
    assert.equal(byId.get(ids[0]).answer, 'Pava Blanca · $34.500');
    assert.equal(byId.get(ids[1]).status, 'failed');
    assert.equal(byId.get(ids[2]).status, 'pending');
    assert.equal(byId.get(ids[2]).answer, null);
    assert.equal(byId.get(ids[3]).status, 'pending');
    assert.equal(byId.get(ids[3]).answer, null);
    const out = '70000000-0000-4000-8000-000000000001';
    await q("INSERT INTO omni_outbox VALUES($1,$2,NULL,$3,'pending',NULL)",[owner,out,ids[0]]);
    assert.equal((await q('SELECT omni_outbox_claim($1,$2) r',[owner,out]))[0].r, null);
    assert.equal((await q('SELECT status,error_code FROM omni_outbox WHERE id=$1',[out]))[0].error_code,'catalog_changed');
  } finally { await db.close(); }
});
