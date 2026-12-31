import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

test('AI catalog price identity preserves exact product and sellable variant IDs', async () => {
  const db = new PGlite();
  const owner = '10000000-0000-4000-8000-000000000001';
  const other = '10000000-0000-4000-8000-000000000002';
  const worker = '20000000-0000-4000-8000-000000000001';
  const suggestion = '30000000-0000-4000-8000-000000000001';
  const white = '41111111-1111-4111-8111-111111111111';
  const black = '42222222-2222-4222-8222-222222222222';
  const hidden = '43333333-3333-4333-8333-333333333333';
  const foreign = '49999999-9999-4999-8999-999999999999';
  const group = '51111111-1111-4111-8111-111111111111';
  const query = async (sql, params = []) => (await db.query(sql, params)).rows;
  try {
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE TABLE public.products(user_id uuid,id uuid PRIMARY KEY,name text,custom_fields jsonb,sale_price numeric,
        stock integer DEFAULT 1,catalog_only boolean DEFAULT false,show_in_catalog boolean DEFAULT true);
      CREATE TABLE public.omni_settings(owner_uid uuid,agent_full_stock boolean);
      CREATE TABLE public.catalog_config(user_id uuid,enabled boolean,show_prices boolean,show_out_of_stock boolean);
      CREATE TABLE public.omni_suggestions(owner_uid uuid,id uuid,worker_id uuid,status text,sources jsonb,
        answer text,lease_until timestamptz,available_at timestamptz,conversation_id uuid);
      CREATE TABLE public.omni_conversations(owner_uid uuid,id uuid);
      CREATE TABLE public.omni_outbox(owner_uid uuid,id uuid,conversation_id uuid,auto_suggestion_id uuid,status text,error_code text);
      CREATE FUNCTION public.omni_outbox_claim(uuid,uuid) RETURNS jsonb
        LANGUAGE sql AS $$ SELECT '{"claimed":true}'::jsonb $$;
      CREATE FUNCTION public.public_product_variant(p_fields jsonb) RETURNS jsonb
        LANGUAGE sql IMMUTABLE SET search_path=public AS $$
          SELECT CASE WHEN p_fields->>'__rivastockVariantGroupId' ~* '^[0-9a-f-]{36}$'
            AND nullif(btrim(p_fields->>'__rivastockVariantName'),'') IS NOT NULL
            AND nullif(btrim(p_fields->>'__rivastockVariantAttribute'),'') IS NOT NULL
            AND nullif(btrim(p_fields->>'__rivastockVariantValue'),'') IS NOT NULL
            THEN jsonb_build_object('groupId',lower(p_fields->>'__rivastockVariantGroupId'),
              'name',btrim(p_fields->>'__rivastockVariantName'),
              'attribute',btrim(p_fields->>'__rivastockVariantAttribute'),
              'value',btrim(p_fields->>'__rivastockVariantValue')) ELSE NULL END $$;
      CREATE FUNCTION public.omni_suggestion_context_v2(uuid,uuid,uuid,jsonb) RETURNS jsonb
        LANGUAGE sql SECURITY DEFINER AS $$ SELECT jsonb_build_object('sources',jsonb_build_object('documents','[]'::jsonb),
          'products',jsonb_build_array(
            jsonb_build_object('id','${white}','name','Nombre anterior','price',99999),
            jsonb_build_object('name','Pava Eléctrica Negra','price',1),
            jsonb_build_object('name','Pava Ambigua','price',19000),
            jsonb_build_object('id','${foreign}','name','Pava Ajena','price',7000),
            jsonb_build_object('name','Pava Sin Precio','price',NULL))) $$;
      INSERT INTO public.products(user_id,id,name,custom_fields,sale_price) VALUES
        ('${owner}','${white}','Pava Eléctrica Blanca',jsonb_build_object(
          '__rivastockVariantGroupId','${group}','__rivastockVariantName','Pava Eléctrica',
          '__rivastockVariantAttribute','Color','__rivastockVariantValue','Blanca'),34500),
        ('${owner}','${black}','Pava Eléctrica Negra',jsonb_build_object(
          '__rivastockVariantGroupId','${group}','__rivastockVariantName','Pava Eléctrica',
          '__rivastockVariantAttribute','Color','__rivastockVariantValue','Negra'),41200),
        ('${owner}','${hidden}','Pava Sin Precio','{}',0),
        ('${owner}','54444444-4444-4444-8444-444444444444','Pava Ambigua','{}',19000),
        ('${owner}','55555555-5555-4555-8555-555555555555','Pava Ambigua','{}',20000),
        ('${other}','${foreign}','Pava Ajena','{}',7000);
      INSERT INTO public.omni_settings VALUES ('${owner}',true);
      INSERT INTO public.omni_suggestions(owner_uid,id,worker_id,status,sources)
        VALUES ('${owner}','${suggestion}','${worker}','processing','{}');
    `);
    const migration = await readFile(new URL('../supabase/migrations/20261228228000_ai_catalog_price_identity.sql', import.meta.url), 'utf8');
    await db.exec(migration);
    const result = (await query('SELECT omni_suggestion_context_v2($1,$2,$3,$4::jsonb) AS data',
      [owner, worker, suggestion, '{"catalog_protocol":1}']))[0].data;
    await assert.rejects(query('SELECT omni_suggestion_context_v2($1,$2,$3,$4::jsonb)',
      [owner, worker, suggestion, '{}']), /Actualizá el Bridge/);
    assert.equal(result.catalog_price_identity, true);
    const [whiteItem, blackItem, ambiguousItem, foreignItem, hiddenItem] = result.products;
    assert.equal(whiteItem.id, white);
    assert.equal(whiteItem.name, 'Pava Eléctrica Blanca');
    assert.equal(whiteItem.price, 34500);
    assert.deepEqual(whiteItem.variant, { groupId: group, name: 'Pava Eléctrica', attribute: 'Color', value: 'Blanca' });
    assert.equal(blackItem.id, black);
    assert.equal(blackItem.price, 41200);
    assert.equal(ambiguousItem.id, undefined);
    assert.equal(ambiguousItem.price, null);
    assert.equal(foreignItem.id, undefined);
    assert.equal(hiddenItem.id, hidden);
    assert.equal(hiddenItem.price, null);
    const persisted = (await query('SELECT sources FROM public.omni_suggestions WHERE id=$1', [suggestion]))[0].sources;
    assert.equal(persisted.products[0].id, white);
    assert.equal(persisted.products[2].id, undefined);
    assert.equal(persisted.catalog_price_identity, true);
    const current = async () => (await query('SELECT ai_catalog_snapshot_current($1,$2::jsonb) AS current',
      [owner, JSON.stringify(persisted)]))[0].current;
    assert.equal(await current(), true);
    await query('UPDATE products SET stock=0 WHERE id=$1', [white]);
    assert.equal(await current(), false);
    await query('UPDATE products SET stock=1 WHERE id=$1', [white]);
    await query(`UPDATE products SET custom_fields=jsonb_set(custom_fields,'{__rivastockVariantValue}','"Verde"') WHERE id=$1`, [white]);
    assert.equal(await current(), false);
    await query(`UPDATE products SET custom_fields=jsonb_set(custom_fields,'{__rivastockVariantValue}','"Blanca"') WHERE id=$1`, [white]);
    await query('UPDATE omni_settings SET agent_full_stock=false WHERE owner_uid=$1', [owner]);
    await query('INSERT INTO catalog_config VALUES ($1,true,false,false)', [owner]);
    assert.equal(await current(), false);
    await query('UPDATE catalog_config SET show_prices=true WHERE user_id=$1', [owner]);
    assert.equal(await current(), true);
    await query('UPDATE omni_settings SET agent_full_stock=true WHERE owner_uid=$1', [owner]);
    const fastId='33333333-3333-4333-8333-333333333333';
    await query("INSERT INTO omni_suggestions(owner_uid,id,status,sources) VALUES ($1,$2,'pending','{}')",[owner,fastId]);
    await query("UPDATE omni_suggestions SET status='ready',answer='Precio',sources=$2::jsonb WHERE id=$1",
      [fastId,JSON.stringify({products:[{id:white,name:'Pava Eléctrica Blanca',price:34500,availability:'in_stock'}]})]);
    const fast=(await query('SELECT status,sources FROM omni_suggestions WHERE id=$1',[fastId]))[0];
    assert.equal(fast.status,'ready');
    assert.equal(fast.sources.catalog_price_identity,true);
    assert.deepEqual(fast.sources.products[0].variant,whiteItem.variant);
    await query("UPDATE omni_suggestions SET status='pending' WHERE id=$1",[fastId]);
    await query("UPDATE omni_suggestions SET status='ready',sources=$2::jsonb WHERE id=$1",
      [fastId,JSON.stringify({products:[{id:white,name:'Pava Eléctrica Blanca',price:99999,availability:'in_stock'}]})]);
    assert.equal((await query('SELECT status FROM omni_suggestions WHERE id=$1',[fastId]))[0].status,'pending');
    await query("UPDATE omni_suggestions SET status='ready',answer='Respuesta' WHERE id=$1", [suggestion]);
    assert.equal((await query('SELECT status FROM omni_suggestions WHERE id=$1', [suggestion]))[0].status, 'ready');
    await query("UPDATE omni_suggestions SET status='processing',worker_id=$2 WHERE id=$1", [suggestion, worker]);
    await query('UPDATE products SET sale_price=35000 WHERE id=$1', [white]);
    await query("UPDATE omni_suggestions SET status='ready',answer='Precio anterior' WHERE id=$1", [suggestion]);
    const requeued = (await query('SELECT status,answer,worker_id FROM omni_suggestions WHERE id=$1', [suggestion]))[0];
    assert.deepEqual(requeued, { status: 'pending', answer: null, worker_id: null });
    await query('UPDATE products SET sale_price=34500 WHERE id=$1', [white]);
    await query("UPDATE omni_suggestions SET status='processing',worker_id=$2 WHERE id=$1", [suggestion, worker]);
    await query("UPDATE omni_suggestions SET status='ready',answer='Respuesta' WHERE id=$1", [suggestion]);
    const conversation='60000000-0000-4000-8000-000000000001', outbox='70000000-0000-4000-8000-000000000001';
    await query('INSERT INTO omni_conversations VALUES ($1,$2)', [owner,conversation]);
    await query("INSERT INTO omni_outbox VALUES ($1,$2,$3,$4,'pending',NULL)", [owner,outbox,conversation,suggestion]);
    assert.deepEqual((await query('SELECT omni_outbox_claim($1,$2) AS data', [owner,outbox]))[0].data, { claimed:true });
    await query('UPDATE products SET sale_price=36000 WHERE id=$1', [white]);
    assert.equal((await query('SELECT omni_outbox_claim($1,$2) AS data', [owner,outbox]))[0].data, null);
    assert.deepEqual((await query('SELECT status,error_code FROM omni_outbox WHERE id=$1', [outbox]))[0],
      { status:'cancelled',error_code:'catalog_changed' });
    assert.equal((await query('SELECT status FROM omni_suggestions WHERE id=$1', [suggestion]))[0].status, 'invalid');
  } finally {
    await db.close();
  }
});
