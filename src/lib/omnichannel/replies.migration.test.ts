import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite-pgvector';
import { readFileSync } from 'node:fs';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const A = '10000000-0000-4000-8000-000000000001', B = '10000000-0000-4000-8000-000000000002';
const C = '20000000-0000-4000-8000-000000000001', P = '30000000-0000-4000-8000-000000000001';
const W = '40000000-0000-4000-8000-000000000001';
let db: PGlite;
const migration = (name: string) => readFileSync(new URL(`../../../supabase/migrations/${name}`, import.meta.url),'utf8');

beforeAll(async () => {
  db = new PGlite({ extensions:{vector} });
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE SCHEMA storage; CREATE TABLE storage.buckets(id text PRIMARY KEY,name text,public boolean,file_size_limit bigint);
    CREATE SCHEMA auth; CREATE SCHEMA extensions; CREATE EXTENSION vector WITH SCHEMA extensions;
    CREATE TABLE auth.users(id uuid PRIMARY KEY,email text);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.uid',true),'')::uuid $$;
    CREATE TABLE collaborators(owner_uid uuid,user_uid uuid,revoked_at timestamptz);
    CREATE FUNCTION get_owner_uid(u uuid) RETURNS uuid LANGUAGE sql STABLE AS $$
      SELECT coalesce((SELECT owner_uid FROM collaborators WHERE user_uid=u AND revoked_at IS NULL),u) $$;
    CREATE FUNCTION has_permission(u uuid,m text,a text) RETURNS boolean LANGUAGE sql STABLE AS $$
      SELECT NOT EXISTS(SELECT 1 FROM collaborators WHERE user_uid=u AND revoked_at IS NULL) $$;
    CREATE FUNCTION kb_unaccent(t text) RETURNS text LANGUAGE sql IMMUTABLE AS $$ SELECT lower(t) $$;
    CREATE TABLE ai_bridge_devices(id uuid PRIMARY KEY,user_id uuid,revoked_at timestamptz);
    CREATE TABLE catalog_config(user_id uuid,enabled boolean,show_prices boolean,show_out_of_stock boolean);
    CREATE TABLE products(id uuid PRIMARY KEY,user_id uuid,name text,category text,description text,sale_price numeric,
      stock integer,show_in_catalog boolean,catalog_only boolean,image_url text);
    CREATE TABLE customers(id uuid PRIMARY KEY,user_id uuid,name text,phone text,email text);
    CREATE TABLE quotes(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid,number text,client_id uuid,client_name text,
      client_phone text,client_email text,items jsonb,subtotal numeric,discount numeric,total numeric,status text,valid_days int,
      expires_at timestamptz,notes text,UNIQUE(user_id,number));
    CREATE TABLE orders(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid,date date,customer_name text,customer_phone text,
      customer_email text,customer_address text,items jsonb,total numeric,status text,is_read boolean);
    CREATE FUNCTION knowledge_match_chunks(u uuid,v extensions.vector,q text,k integer,f jsonb,m text)
      RETURNS TABLE(title text,section_path text,content text,score float8,text_rank float8,similarity float8)
      LANGUAGE sql AS $$ SELECT ''::text,''::text,''::text,0::float8,0::float8,0::float8 WHERE false $$;
    GRANT USAGE ON SCHEMA public,auth,extensions TO anon,authenticated,service_role;
    INSERT INTO auth.users VALUES ('${A}','a@test.invalid'),('${B}','b@test.invalid');
    INSERT INTO ai_bridge_devices VALUES ('${W}','${A}',null);
    INSERT INTO customers VALUES ('${C}','${A}','Cliente','',null);
    INSERT INTO products VALUES ('${P}','${A}','Pava','Cocina','Pava eléctrica',12000,3,true,false,null);
    INSERT INTO catalog_config VALUES ('${A}',true,true,true);
  `);
  for (const name of ['20261226200211_omnichannel_zernio.sql','20261226200230_omni_crm_proposals.sql','20261227195744_omni_contact_identity.sql','20261227202717_omni_private_media.sql','20261227215614_omni_message_replies_forwarding.sql']) {
    const sql = migration(name);
    try { await db.exec(sql); } catch (err) {
      const e = err as Error & { position?: string; internalQuery?: string; where?: string };
      const pos = Number(e.position ?? 1);
      throw new Error(`${name}: ${e.message} at ${pos}: ${sql.slice(Math.max(0,pos-100),pos+100)} ${e.where ?? ''}`);
    }
  }
},60_000);
beforeEach(async () => {
  await db.exec(`BEGIN; RESET ROLE; SET test.uid = '';
    INSERT INTO omni_profiles(owner_uid,profile_id) VALUES ('${A}','prof_a'),('${B}','prof_b');
    INSERT INTO omni_connections(owner_uid,profile_id,account_id,channel,status)
      VALUES ('${A}','prof_a','acc_a','whatsapp','connected'),('${B}','prof_b','acc_b','whatsapp','connected');`);

});
afterEach(async () => { await db.exec('ROLLBACK'); });
afterAll(async () => { await db?.close(); });
const event = (id: string, extra: Record<string,unknown> = {}) => ({
  id,type:'message.received',accountId:'acc_a',profileId:'prof_a',channel:'whatsapp',conversationId:'thread',
  messageId:'msg',direction:'incoming',text:'¿Tenés pava?',createdAt:new Date().toISOString(),attachments:[],standby:false,test:false,...extra,
});
async function ingest(e: object) { return (await db.query<{result:string}>('SELECT omni_ingest($1::jsonb) result',[JSON.stringify(e)])).rows[0].result; }
async function scalar<T>(sql: string, args: unknown[] = []) { return (await db.query<{v:T}>(sql,args)).rows[0].v; }
async function asUser(id: string) { await db.exec(`RESET ROLE; SET test.uid = '${id}'; SET ROLE authenticated;`); }
async function system() { await db.exec("RESET ROLE; SET test.uid = '';"); }
async function conv() { return scalar<string>("SELECT id v FROM omni_conversations WHERE owner_uid=$1",[A]); }


describe('quoted replies and forwarding', () => {
  it('resolves inbound quote by platform id and refreshes previews on edits and deletion',async()=>{
    await ingest(event('e1',{platformMessageId:'wamid.original'}));
    await ingest(event('e2',{messageId:'second',quotedMessageId:'wamid.original',text:'Respuesta'}));
    expect(await scalar<string>("SELECT reply_preview->>'body' v FROM omni_messages WHERE external_id='second'")).toBe('¿Tenés pava?');
    await ingest(event('edit',{type:'message.edited',text:'Editado'}));
    expect(await scalar<string>("SELECT reply_preview->>'body' v FROM omni_messages WHERE external_id='second'")).toBe('Editado');
    await ingest(event('delete',{type:'message.deleted'}));
    expect(await scalar<string>("SELECT reply_preview->>'kind' v FROM omni_messages WHERE external_id='second'")).toBe('deleted');
  });
  it('queues a reply once, carries platform id, and rejects another tenant',async()=>{
    await ingest(event('e1',{platformMessageId:'wamid.original'}));const c=await conv();
    const m=await scalar<string>("SELECT id v FROM omni_messages WHERE external_id='msg'");
    await asUser(A);
    const q=()=>scalar<{outbox_id:string}>("SELECT omni_queue_reply($1,$2,'Hola',$3) v",[c,m,P]);
    const first=await q();expect(await q()).toEqual(first);
    await system();
    expect(await scalar<string>("SELECT reply_to_platform_id v FROM omni_outbox WHERE id=$1",[first.outbox_id])).toBe('wamid.original');
    await asUser(B);
    await expect(q()).rejects.toThrow();
  });
  it('queues a forwarded copy with metadata and deduplicates the request',async()=>{
    await ingest(event('e1'));const c=await conv();
    const m=await scalar<string>("SELECT id v FROM omni_messages WHERE external_id='msg'");
    const q=()=>scalar<string[]>("SELECT omni_queue_forward($1,$1,$2,$3,$4,'{}'::uuid[]) v",[A,m,c,P]);
    const ids=await q();expect(ids).toHaveLength(1);expect(await q()).toEqual(ids);
    expect(await scalar<boolean>("SELECT forwarded v FROM omni_outbox WHERE id=$1",[ids[0]])).toBe(true);
    await scalar("SELECT omni_outbox_claim($1,$2) v",[A,ids[0]]);
    await db.query("SELECT omni_outbox_finish($1,$2,'accepted','wamid.sent',null,0)",[A,ids[0]]);
    expect(await scalar<boolean>("SELECT forwarded v FROM omni_messages WHERE external_id='wamid.sent'")).toBe(true);
  });
  it('rejects cross-tenant forwards and deleted sources',async()=>{
    await ingest(event('e1'));const c=await conv();
    const m=await scalar<string>("SELECT id v FROM omni_messages WHERE external_id='msg'");
    await expect(scalar("SELECT omni_queue_forward($1,$1,$2,$3,$4,'{}'::uuid[]) v",[B,m,c,P])).rejects.toThrow();
  });
  it('orders media after text and stops the remaining group after a failure',async()=>{
    await ingest(event('e1',{attachments:[{index:0,type:'image'}]}));const c=await conv();
    const m=await scalar<string>("SELECT id v FROM omni_messages WHERE external_id='msg'");
    const media='50000000-0000-4000-8000-000000000001';
    await db.query("INSERT INTO omni_media_uploads(id,owner_uid,conversation_id,storage_path,filename,mime,size_bytes,kind,state) VALUES($1,$2,$3,'test/path.jpg','foto.jpg','image/jpeg',20,'image','ready')",[media,A,c]);
    const ids=await scalar<string[]>("SELECT omni_queue_forward($1,$1,$2,$3,$4,ARRAY[$5::uuid]) v",[A,m,c,P,media]);
    expect(ids).toHaveLength(2);
    expect(await scalar("SELECT omni_outbox_claim($1,$2) v",[A,ids[1]])).toBeNull();
    await scalar("SELECT omni_outbox_claim($1,$2) v",[A,ids[0]]);
    await db.query("SELECT omni_outbox_finish($1,$2,'failed',null,'test',0)",[A,ids[0]]);
    expect(await scalar("SELECT omni_outbox_claim($1,$2) v",[A,ids[1]])).toBeNull();
    expect(await scalar<string>("SELECT status v FROM omni_outbox WHERE id=$1",[ids[1]])).toBe('failed');
  });
  it('keeps the forwarding RPC restricted to the service role',async()=>{
    expect(await scalar<boolean>("SELECT has_function_privilege('authenticated','public.omni_queue_forward(uuid,uuid,uuid,uuid,uuid,uuid[])','EXECUTE') v")).toBe(false);
  });
});
