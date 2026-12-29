import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { it } from 'vitest';

it('routes Codex turns through the model and only attaches requested product photos', async () => {
  const db = new PGlite();
  const q = async (sql, args = []) => (await db.query(sql, args)).rows;
  const owner = '11111111-1111-4111-8111-111111111111';
  const worker = '22222222-2222-4222-8222-222222222222';
  const product = '33333333-3333-4333-8333-333333333333';
  const cid = '44444444-4444-4444-8444-444444444444';
  try {
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE SCHEMA extensions;
      CREATE TABLE ai_bridge_devices(id uuid primary key,user_id uuid,revoked_at timestamptz);
      CREATE TABLE omni_settings(owner_uid uuid primary key,suggestions_enabled boolean,auto_reply_enabled boolean,
        auto_reply_since timestamptz,agent_full_stock boolean,agent_share_images boolean,agent_text_model text,
        agent_multimedia_enabled boolean,agent_fallback text,agent_greeting text);
      CREATE TABLE omni_conversations(id uuid primary key,owner_uid uuid,control text,version bigint);
      CREATE TABLE omni_messages(id uuid primary key default gen_random_uuid(),owner_uid uuid,conversation_id uuid,
        direction text,body text,status text,occurred_at timestamptz default now());
      CREATE TABLE omni_suggestions(id uuid primary key default gen_random_uuid(),owner_uid uuid,conversation_id uuid,
        version bigint,status text default 'pending',created_at timestamptz default now(),
        available_at timestamptz default now(),lease_until timestamptz,worker_id uuid,answer text,sources jsonb default '{}');
      CREATE TABLE omni_agent_media_workers(worker_id uuid primary key,owner_uid uuid,last_seen_at timestamptz);
      CREATE TABLE products(id uuid primary key,user_id uuid,name text,custom_fields jsonb,stock numeric,
        sale_price numeric,catalog_only boolean);
      CREATE TABLE omni_outbox(id uuid primary key default gen_random_uuid(),owner_uid uuid,conversation_id uuid,
        request_key uuid,body text,auto_suggestion_id uuid,auto_product_id uuid,auto_product_price numeric,
        auto_image_order integer,available_at timestamptz default now(),created_at timestamptz default now(),
        status text default 'pending',unique(owner_uid,request_key));
      CREATE UNIQUE INDEX outbox_image_order ON omni_outbox(auto_suggestion_id,auto_image_order) WHERE auto_image_order IS NOT NULL;
      CREATE UNIQUE INDEX outbox_first ON omni_outbox(owner_uid,auto_suggestion_id)
        WHERE auto_suggestion_id IS NOT NULL AND coalesce(auto_image_order,0)=0;
      CREATE FUNCTION omni_agent_normalize(text) RETURNS text LANGUAGE sql IMMUTABLE AS
        $$ SELECT btrim(regexp_replace(lower(translate(coalesce($1,''),'áéíóúüñ','aeiouun')),'[^a-z0-9]+',' ','g')) $$;
      CREATE FUNCTION omni_agent_media_list(uuid,uuid) RETURNS jsonb LANGUAGE sql AS $$ SELECT '[]'::jsonb $$;
      CREATE FUNCTION omni_agent_chat_history(uuid,uuid) RETURNS jsonb LANGUAGE sql AS $$
        SELECT coalesce(jsonb_agg(jsonb_build_object('role',CASE WHEN direction='incoming' THEN 'customer' ELSE 'assistant' END,
          'text',body) ORDER BY occurred_at),'[]') FROM omni_messages WHERE owner_uid=$1 AND conversation_id=$2 $$;
      CREATE FUNCTION omni_agent_stock_page(uuid,text,uuid) RETURNS jsonb LANGUAGE sql AS
        $$ SELECT '{"answer":"Respuesta rápida","products":[]}'::jsonb $$;
      CREATE FUNCTION omni_agent_photo(uuid,uuid,numeric) RETURNS text LANGUAGE sql AS $$ SELECT 'https://example.test/photo.jpg' $$;
      CREATE FUNCTION omni_agent_price(numeric) RETURNS text LANGUAGE sql AS $$ SELECT $1::text $$;
    `);
    await db.exec(await readFile(new URL('../../../supabase/migrations/20261228174555_omni_codex_conversation_intelligence.sql', import.meta.url), 'utf8'));
    await db.exec(await readFile(new URL('../../../supabase/migrations/20261229000100_omni_photo_offer_followup.sql', import.meta.url), 'utf8'));
    await db.exec(`
      CREATE TRIGGER apply_fast AFTER INSERT ON omni_suggestions FOR EACH ROW EXECUTE FUNCTION omni_agent_apply_fast();
      INSERT INTO ai_bridge_devices VALUES ('${worker}','${owner}',NULL);
      INSERT INTO omni_settings VALUES ('${owner}',true,true,now()-interval '1 minute',true,true,'codex-luna',false,'Contame más','Hola');
      INSERT INTO omni_conversations VALUES ('${cid}','${owner}','suggest',1);
      INSERT INTO omni_messages(owner_uid,conversation_id,direction,body,status,occurred_at) VALUES
        ('${owner}','${cid}','outgoing','Auricular S20 c/visor - $ 12.200','sent',now()-interval '1 minute'),
        ('${owner}','${cid}','incoming','¿Me podés mandar el auricular S20?','received',now());
    `);
    const suggestion = (await q('insert into omni_suggestions(owner_uid,conversation_id,version) values($1,$2,1) returning id,status', [owner,cid]))[0];
    assert.equal((await q('select status from omni_suggestions where id=$1',[suggestion.id]))[0].status,'pending');
    const task = (await q("select omni_suggestion_worker('claim',$1,$2) r",[owner,worker]))[0].r;
    assert.equal(task.model,'codex-luna');
    assert.match(task.question,/mandar el auricular S20/);
    assert.ok(task.history.some(m => m.role === 'assistant' && m.text.includes('Auricular S20')));
    const sources = { documents: [], products: [{ id: product, name: 'Auricular S20', price: 12200 }] };
    await q('update omni_suggestions set sources=$2::jsonb where id=$1',[suggestion.id,JSON.stringify(sources)]);
    await q("select omni_suggestion_worker('complete',$1,$2,$3,$4::jsonb)",[owner,worker,suggestion.id,JSON.stringify({answer:'¿A qué dirección sería el envío?'})]);
    await q('select * from omni_auto_prepare($1)',[owner]);
    let out = await q('select body,auto_product_id,auto_image_order from omni_outbox where auto_suggestion_id=$1',[suggestion.id]);
    assert.equal(out.length,1);
    assert.equal(out[0].auto_product_id,null);
    assert.match(out[0].body,/dirección/);

    await q('update omni_conversations set version=2 where id=$1',[cid]);
    await q("insert into omni_messages(owner_uid,conversation_id,direction,body,status,occurred_at) values($1,$2,'incoming','¿Me pasás una foto del S20?','received',now()+interval '2 seconds')",[owner,cid]);
    const second = (await q('insert into omni_suggestions(owner_uid,conversation_id,version) values($1,$2,2) returning id',[owner,cid]))[0].id;
    const next = (await q("select omni_suggestion_worker('claim',$1,$2) r",[owner,worker]))[0].r;
    assert.equal(next.id,second);
    await q('update omni_suggestions set sources=$2::jsonb where id=$1',[second,JSON.stringify(sources)]);
    await q("select omni_suggestion_worker('complete',$1,$2,$3,$4::jsonb)",[owner,worker,second,JSON.stringify({answer:'Te paso la foto.'})]);
    await q('select * from omni_auto_prepare($1)',[owner]);
    await q('select * from omni_auto_prepare($1)',[owner]);
    out = await q('select body,auto_product_id,auto_image_order from omni_outbox where auto_suggestion_id=$1 order by auto_image_order',[second]);
    assert.equal(out.length,2);
    assert.equal(out[0].auto_product_id,null);
    assert.equal(out[1].auto_product_id,product);
    assert.match(out[1].body,/Auricular S20/);
    assert.equal((await q("select omni_agent_should_share_images('No me mandes fotos') r"))[0].r,false);
    assert.equal((await q("select omni_agent_should_share_images('¿Me lo podés mandar a domicilio?') r"))[0].r,false);

    await q("update omni_settings set agent_text_model='codex-sol' where owner_uid=$1",[owner]);
    await q('update omni_conversations set version=3 where id=$1',[cid]);
    await q("insert into omni_messages(owner_uid,conversation_id,direction,body,status,occurred_at) values($1,$2,'incoming','Gracias','received',now()+interval '3 seconds')",[owner,cid]);
    const third = (await q('insert into omni_suggestions(owner_uid,conversation_id,version) values($1,$2,3) returning id',[owner,cid]))[0].id;
    await q("select omni_suggestion_worker('claim',$1,$2)",[owner,worker]);
    await q("update omni_suggestions set sources='{\"documents\":[],\"products\":[]}' where id=$1",[third]);
    await q("select omni_suggestion_worker('complete',$1,$2,$3,$4::jsonb)",[owner,worker,third,JSON.stringify({answer:'¡De nada!'})]);
    assert.equal((await q('select answer from omni_suggestions where id=$1',[third]))[0].answer,'¡De nada!');

    const blue='55555555-5555-4555-8555-555555555555';
    await q("insert into products values ($1,$2,'Auricular S20 Rosa','{}',4,12200,false),($3,$2,'Auricular S20 Azul','{}',3,13000,false)",[product,owner,blue]);
    const variants=[{id:product,name:'Auricular S20 Rosa',price:12200},{id:blue,name:'Auricular S20 Azul',price:13000}];
    const target=async (own=owner,items=variants)=>(await q('select omni_photo_followup_target($1,$2,$3::jsonb) r',[own,cid,JSON.stringify(items)]))[0].r;
    const message=async (direction,body,seconds)=>q(
      "insert into omni_messages(owner_uid,conversation_id,direction,body,status,occurred_at) values($1,$2,$3,$4,$5,now()+($6||' seconds')::interval)",
      [owner,cid,direction,body,direction==='incoming'?'received':'sent',seconds]);
    await message('outgoing','¿Querés una foto del S20 Rosa?',4);
    await message('incoming','Mandame el S20',5);
    assert.equal(await target(),product);
    assert.equal(await target('99999999-9999-4999-8999-999999999999'),null);
    assert.equal(await target(owner,[{...variants[0],price:1}]),null);
    await q('update omni_conversations set version=4 where id=$1',[cid]);
    const fourth=(await q('insert into omni_suggestions(owner_uid,conversation_id,version) values($1,$2,4) returning id',[owner,cid]))[0].id;
    await q("select omni_suggestion_worker('claim',$1,$2)",[owner,worker]);
    await q('update omni_suggestions set sources=$2::jsonb where id=$1',[fourth,JSON.stringify({products:variants})]);
    await q("select omni_suggestion_worker('complete',$1,$2,$3,$4::jsonb)",[owner,worker,fourth,JSON.stringify({answer:'Dale, verifico la foto.'})]);
    await q('select * from omni_auto_prepare($1)',[owner]);
    out=await q('select body,auto_product_id from omni_outbox where auto_suggestion_id=$1 order by auto_image_order',[fourth]);
    assert.equal(out.length,2);
    assert.equal(out[0].auto_product_id,null);
    assert.equal(out[1].auto_product_id,product);

    await message('outgoing','¿Querés una foto del S20 o coordinamos el envío?',6);
    await message('incoming','Mandame el S20',7);
    assert.equal(await target(),null);
    await message('outgoing','¿Querés una foto del S20?',8);
    await message('incoming','Sí',9);
    assert.equal(await target(),null); // Two variants, neither explicitly offered.
    await message('outgoing','¿En qué dirección sería el envío?',10);
    await message('incoming','Mandame el S20',11);
    assert.equal(await target(),null);
    await message('outgoing','¿Querés una foto del S20 Rosa? ¿Querés comprarlo?',11.2);
    await message('incoming','Sí',11.4);
    assert.equal(await target(),null);

    // Identical product names still require the offered variant value.
    await q("update products set name='Auricular S20',custom_fields=jsonb_build_object('__rivastockVariantValue','Rosa') where id=$1",[product]);
    await q("update products set name='Auricular S20',custom_fields=jsonb_build_object('__rivastockVariantValue','Azul') where id=$1",[blue]);
    await message('outgoing','¿Te paso una imagen del S20 Rosa?',12);
    await message('incoming','Sí, por favor',13);
    assert.equal(await target(),product);
    await db.exec("CREATE OR REPLACE FUNCTION omni_agent_photo(uuid,uuid,numeric) RETURNS text LANGUAGE sql AS $$ SELECT NULL::text $$");
    await q('update omni_conversations set version=5 where id=$1',[cid]);
    const fifth=(await q('insert into omni_suggestions(owner_uid,conversation_id,version) values($1,$2,5) returning id',[owner,cid]))[0].id;
    await q("select omni_suggestion_worker('claim',$1,$2)",[owner,worker]);
    await q('update omni_suggestions set sources=$2::jsonb where id=$1',[fifth,JSON.stringify({products:variants})]);
    await q("select omni_suggestion_worker('complete',$1,$2,$3,$4::jsonb)",[owner,worker,fifth,JSON.stringify({answer:'Tengo que verificar la foto.'})]);
    await q('select * from omni_auto_prepare($1)',[owner]);
    out=await q('select auto_product_id from omni_outbox where auto_suggestion_id=$1',[fifth]);
    assert.equal(out.length,1);
    assert.equal(out[0].auto_product_id,null);
    await q('update omni_settings set agent_share_images=false where owner_uid=$1',[owner]);
    await message('outgoing','¿Querés una foto del S20 Rosa?',14);
    await message('incoming','Dale',15);
    await q('update omni_conversations set version=6 where id=$1',[cid]);
    const sixth=(await q('insert into omni_suggestions(owner_uid,conversation_id,version) values($1,$2,6) returning id',[owner,cid]))[0].id;
    await q("select omni_suggestion_worker('claim',$1,$2)",[owner,worker]);
    await q('update omni_suggestions set sources=$2::jsonb where id=$1',[sixth,JSON.stringify({products:variants})]);
    await q("select omni_suggestion_worker('complete',$1,$2,$3,$4::jsonb)",[owner,worker,sixth,JSON.stringify({answer:'No puedo compartir fotos.'})]);
    await q('select * from omni_auto_prepare($1)',[owner]);
    out=await q('select auto_product_id from omni_outbox where auto_suggestion_id=$1',[sixth]);
    assert.equal(out.length,1);
    assert.equal(out[0].auto_product_id,null);
  } finally { await db.close(); }
}, 60000);
