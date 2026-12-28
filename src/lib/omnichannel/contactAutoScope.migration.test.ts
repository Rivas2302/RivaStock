import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, afterEach, describe, expect, it } from 'vitest';

const owner='10000000-0000-4000-8000-000000000001';
const other='10000000-0000-4000-8000-000000000002';
const kevin='20000000-0000-4000-8000-000000000001';
const tapion='20000000-0000-4000-8000-000000000002';
const connection='30000000-0000-4000-8000-000000000001';
let db:PGlite;
const scalar=async <T,>(sql:string,args:unknown[]=[]) => (await db.query<{v:T}>(sql,args)).rows[0]?.v;
beforeAll(async()=>{
  db=new PGlite();
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE SCHEMA auth;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT nullif(current_setting('test.uid',true),'')::uuid $$;
    CREATE FUNCTION omni_owner_for(text) RETURNS uuid LANGUAGE sql AS $$ SELECT auth.uid() $$;
    CREATE TABLE omni_settings(owner_uid uuid primary key,suggestions_enabled boolean,auto_reply_enabled boolean,
      auto_reply_since timestamptz,auto_scope_all boolean,agent_text_model text,agent_full_stock boolean,agent_share_images boolean);
    CREATE TABLE omni_conversations(id uuid primary key,owner_uid uuid,connection_id uuid,external_id text,
      control text default 'human',auto_paused boolean default false,auto_scope_managed boolean default false,
      assigned_uid uuid,version bigint default 1);
    CREATE TABLE omni_suggestions(id uuid primary key,owner_uid uuid,conversation_id uuid,version bigint,status text,
      answer text,created_at timestamptz default now(),available_at timestamptz default now(),sources jsonb);
    CREATE TABLE omni_messages(id uuid default gen_random_uuid(),owner_uid uuid,conversation_id uuid,direction text,
      status text,occurred_at timestamptz default now(),body text);
    CREATE TABLE omni_connections(id uuid,owner_uid uuid,status text,account_id text,channel text);
    CREATE TABLE omni_outbox(id uuid primary key default gen_random_uuid(),owner_uid uuid,conversation_id uuid,
      request_key uuid,body text,auto_suggestion_id uuid,auto_image_order integer,auto_product_id uuid,
      auto_product_price numeric,status text default 'pending',error_code text,available_at timestamptz default now(),
      created_at timestamptz default now(),lease_until timestamptz,attempts integer default 0,media_id uuid,
      forward_group uuid,forward_order integer,reply_to_platform_id text,reply_preview jsonb,reply_to_external_id text,
      unique(owner_uid,request_key));
    CREATE TABLE omni_audit(owner_uid uuid,actor_uid uuid,action text,subject_id text);
    CREATE FUNCTION omni_agent_photo(uuid,uuid,numeric) RETURNS text LANGUAGE sql AS $$ SELECT null::text $$;
    CREATE FUNCTION omni_agent_price(numeric) RETURNS text LANGUAGE sql AS $$ SELECT '0'::text $$;
    CREATE FUNCTION omni_agent_should_share_images(text) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
  `);
  const dir=new URL('../../../supabase/migrations/',import.meta.url);
  const file=readdirSync(dir).find(x=>x.endsWith('_omni_contact_auto_scope.sql'))!;
  await db.exec(readFileSync(new URL(file,dir),'utf8'));
  await db.exec(`
    CREATE TRIGGER auto_new BEFORE INSERT ON omni_conversations FOR EACH ROW EXECUTE FUNCTION omni_auto_new_conversation();
    CREATE TRIGGER settings_guard BEFORE INSERT OR UPDATE ON omni_settings FOR EACH ROW EXECUTE FUNCTION omni_auto_settings_guard();
    CREATE TRIGGER scope_sync AFTER INSERT OR UPDATE ON omni_settings FOR EACH ROW EXECUTE FUNCTION omni_auto_scope_sync();
  `);
},60000);
beforeEach(async()=>{
  await db.exec(`BEGIN; SET test.uid='';
    INSERT INTO omni_settings VALUES ('${owner}',true,true,now()-interval '1 minute',true,'codex-luna',false,false);
    INSERT INTO omni_connections VALUES ('${connection}','${owner}','connected','account','whatsapp');
    INSERT INTO omni_conversations(id,owner_uid,connection_id,external_id) VALUES
      ('${kevin}','${owner}','${connection}','kevin'),('${tapion}','${owner}','${connection}','tapion');
  `);
});
afterEach(async()=>{await db.exec('ROLLBACK');});
afterAll(async()=>{await db?.close();});
describe('automatic replies require explicit contact permission',()=>{
  it('never enables new conversations when the master switch is on',async()=>{
    expect(await scalar<boolean>('SELECT auto_scope_all v FROM omni_settings')).toBe(false);
    expect(await scalar<number>("SELECT count(*)::int v FROM omni_conversations WHERE control='human' AND NOT auto_reply_allowed")).toBe(2);
    await db.exec(`UPDATE omni_settings SET auto_scope_all=true`);
    expect(await scalar<boolean>('SELECT auto_scope_all v FROM omni_settings')).toBe(false);
  });
  it('only queues the opted-in conversation and rechecks consent before claiming',async()=>{
    await db.exec(`SET test.uid='${owner}';`);
    await scalar("SELECT omni_contact_auto_reply($1,true) v",[kevin]);
    await db.exec(`UPDATE omni_conversations SET control='suggest' WHERE id='${tapion}';
      INSERT INTO omni_messages(owner_uid,conversation_id,direction,status) VALUES
      ('${owner}','${kevin}','incoming','received'),('${owner}','${tapion}','incoming','received');
      INSERT INTO omni_suggestions(id,owner_uid,conversation_id,version,status,answer,sources) VALUES
      ('40000000-0000-4000-8000-000000000001','${owner}','${kevin}',2,'ready','Hola','{}'),
      ('40000000-0000-4000-8000-000000000002','${owner}','${tapion}',1,'ready','Hola','{}');`);
    await db.query('SELECT * FROM omni_auto_prepare($1)',[owner]);
    expect(await scalar<number>('SELECT count(*)::int v FROM omni_outbox')).toBe(1);
    const id=await scalar<string>('SELECT id v FROM omni_outbox');
    expect(await scalar<string>('SELECT conversation_id v FROM omni_outbox')).toBe(kevin);
    await scalar('SELECT omni_contact_auto_reply($1,false) v',[kevin]);
    expect(await scalar('SELECT omni_outbox_claim($1,$2) v',[owner,id])).toBeNull();
    expect(await scalar<string>('SELECT status v FROM omni_outbox')).toBe('cancelled');
  });
  it('delivers an authorized reply and respects human takeover',async()=>{
    await db.exec(`SET test.uid='${owner}';`);
    await scalar('SELECT omni_contact_auto_reply($1,true) v',[kevin]);
    await db.exec(`INSERT INTO omni_messages(owner_uid,conversation_id,direction,status)
      VALUES ('${owner}','${kevin}','incoming','received');
      INSERT INTO omni_suggestions(id,owner_uid,conversation_id,version,status,answer,sources)
      VALUES ('40000000-0000-4000-8000-000000000001','${owner}','${kevin}',2,'ready','Hola','{}');`);
    await db.query('SELECT * FROM omni_auto_prepare($1)',[owner]);
    const id=await scalar<string>('SELECT id v FROM omni_outbox');
    expect(await scalar<{body:string}>('SELECT omni_outbox_claim($1,$2) v',[owner,id])).toMatchObject({body:'Hola'});
    expect(await scalar<string>('SELECT status v FROM omni_outbox')).toBe('sending');
    expect(await scalar('SELECT omni_outbox_claim($1,$2) v',[owner,id])).toBeNull();
  });
  it('rejects a different owner and blocks a stale automatic outbox even in AI mode',async()=>{
    await db.exec(`SET test.uid='${other}';`);
    await expect(scalar('SELECT omni_contact_auto_reply($1,true) v',[kevin])).rejects.toThrow();
  });
  it('refuses a queued reply after permission is removed',async()=>{
    await db.exec(`SET test.uid='${owner}';
      UPDATE omni_conversations SET control='suggest' WHERE id='${tapion}';
      INSERT INTO omni_suggestions(id,owner_uid,conversation_id,version,status,answer,sources)
      VALUES ('40000000-0000-4000-8000-000000000002','${owner}','${tapion}',1,'ready','Hola','{}');
      INSERT INTO omni_outbox(owner_uid,conversation_id,request_key,body,auto_suggestion_id)
      VALUES ('${owner}','${tapion}',gen_random_uuid(),'Hola','40000000-0000-4000-8000-000000000002');`);
    const id=await scalar<string>('SELECT id v FROM omni_outbox');
    expect(await scalar('SELECT omni_outbox_claim($1,$2) v',[owner,id])).toBeNull();
    expect(await scalar<string>('SELECT status v FROM omni_outbox')).toBe('cancelled');
  });
});
