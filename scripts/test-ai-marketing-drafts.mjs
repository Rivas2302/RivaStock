import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';

test('marketing drafts verify product ownership, photo, price and revisions',async()=>{
  const db=new PGlite();
  const owner='10000000-0000-4000-8000-000000000001',other='10000000-0000-4000-8000-000000000002';
  const id='20000000-0000-4000-8000-000000000001';
  const q=async(sql,args=[])=>(await db.query(sql,args)).rows;
  try {
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE FUNCTION prevent_suspended_business_writes() RETURNS trigger LANGUAGE plpgsql AS
        $$ BEGIN IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW; END $$;
      CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY);
      CREATE FUNCTION omni_owner_for(text) RETURNS uuid LANGUAGE sql STABLE AS
        $$ SELECT nullif(current_setting('test.uid',true),'')::uuid $$;
      CREATE FUNCTION business_require_active(uuid) RETURNS void LANGUAGE plpgsql AS $$ BEGIN RETURN; END $$;
      CREATE FUNCTION business_module_enabled(uuid,text) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
      CREATE TABLE products(user_id uuid,id uuid,name text,sale_price numeric,image_url text,images text[],UNIQUE(user_id,id));
      CREATE TABLE catalog_config(user_id uuid,business_name text,logo_url text,primary_color text);
      INSERT INTO auth.users VALUES ('${owner}'),('${other}');
      INSERT INTO products VALUES ('${owner}','${id}','P9 Pro Max',20000,NULL,ARRAY['https://example.invalid/p9.png']);
      INSERT INTO catalog_config VALUES ('${owner}','RivaTech','https://example.invalid/logo.png','#16803c');
    `);
    await db.exec(await readFile(new URL('../supabase/migrations/20261228216000_ai_marketing_drafts.sql',import.meta.url),'utf8'));
    await db.exec(`SET ROLE authenticated; SET test.uid='${owner}';`);
    const call=async(action,draft=null,data=null,revision=null)=>(await q(
      'SELECT ai_marketing_draft_manage($1,$2,$3::jsonb,$4) AS data',
      [action,draft,data===null?null:JSON.stringify(data),revision]))[0].data;
    const data={product_id:id,price:20000,photo_url:'https://example.invalid/p9.png',title:'P9 Pro Max',caption:'Texto editable'};
    assert.equal((await call('brand')).brand_name,'RivaTech');
    assert.equal((await call('search',null,{query:'P9'}))[0].id,id);
    await assert.rejects(call('save',null,{...data,photo_url:'https://example.invalid/otra.png'}),/Foto no autorizada/);
    await assert.rejects(call('save',null,{...data,price:1}),/precio cambió/);
    const draft=await call('save',null,data);
    assert.equal((await call('get',draft.id)).current_price,20000);
    await assert.rejects(call('save',draft.id,data,99),/borrador cambió/);
    await db.exec(`SET test.uid='${other}';`);
    assert.deepEqual(await call('list'),[]);
    await assert.rejects(call('get',draft.id),/inválido/);
    await assert.rejects(call('verify',null,data),/precio cambió/);
    await db.exec(`RESET ROLE; UPDATE products SET sale_price=25000; SET ROLE authenticated; SET test.uid='${owner}';`);
    await assert.rejects(call('verify',null,data),/precio cambió/);
    assert.equal((await call('get',draft.id)).current_price,25000);
    await call('delete',draft.id,null,draft.revision);
    assert.deepEqual(await call('list'),[]);
  } finally {await db.close();}
});
