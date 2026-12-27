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
  for (const name of ['20261226200211_omnichannel_zernio.sql','20261226200230_omni_crm_proposals.sql','20261227195744_omni_contact_identity.sql','20261227202717_omni_private_media.sql']) {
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

describe('omnichannel durable inbox', () => {
  it('deduplicates events and isolates accounts even with identical external IDs', async () => {
    expect(await ingest(event('e1'))).toBe('recorded');
    expect(await ingest(event('e1'))).toBe('duplicate');
    expect(await ingest(event('e2',{accountId:'acc_b',profileId:'prof_b'}))).toBe('recorded');
    expect(await scalar<number>('SELECT count(*)::int v FROM omni_messages')).toBe(2);
    expect(await ingest(event('bad',{accountId:'acc_a',profileId:'prof_b'}))).toBe('unrouted');
    await asUser(A);
    expect(await scalar<number>('SELECT count(*)::int v FROM omni_messages')).toBe(1);
    await asUser(B);
    expect(await scalar<number>('SELECT count(*)::int v FROM omni_messages')).toBe(1);
  });
  it('keeps receipts received before messages and never schedules tests or outgoing echoes', async () => {
    await ingest(event('receipt',{type:'message.read',direction:'outgoing'}));
    await ingest(event('sent',{type:'message.sent',direction:'outgoing'}));
    expect(await scalar<string>("SELECT status v FROM omni_messages WHERE external_id='msg'")).toBe('read');
    await ingest(event('test',{messageId:'test',test:true}));
    expect(await scalar<number>('SELECT count(*)::int v FROM omni_messages')).toBe(1);
    expect(await scalar<number>('SELECT count(*)::int v FROM omni_suggestions')).toBe(0);
  });

  it('applies an early edit and never restores a deleted message', async () => {
    const now = Date.now();
    await ingest(event('edit',{type:'message.edited',text:'Corregido',createdAt:new Date(now).toISOString()}));
    await ingest(event('original',{createdAt:new Date(now-1000).toISOString()}));
    expect(await scalar<string>("SELECT body v FROM omni_messages WHERE external_id='msg'")).toBe('Corregido');
    await ingest(event('delete',{type:'message.deleted'}));
    await ingest(event('late-edit',{type:'message.edited',text:'No restaurar',createdAt:new Date(now+1000).toISOString()}));
    expect(await scalar<null>("SELECT body v FROM omni_messages WHERE external_id='msg'")).toBeNull();
  });
  it('invalidates suggestions on human takeover and never generates for old messages on resume', async () => {
    await ingest(event('e1')); const id = await conv();
    await asUser(A);
    await db.query("SELECT omni_operator('settings',null,'{\"enabled\":true}')");
    await db.query("SELECT omni_operator('control',$1,'{\"control\":\"suggest\"}')",[id]);
    await system(); await ingest(event('e2',{messageId:'msg2'}));
    expect(await scalar<number>("SELECT count(*)::int v FROM omni_suggestions WHERE status='pending'")).toBe(1);
    await asUser(A);
    await db.query("SELECT omni_operator('control',$1,'{\"control\":\"human\"}')",[id]);
    await db.query("SELECT omni_operator('control',$1,'{\"control\":\"suggest\"}')",[id]);
    await system();
    expect(await scalar<number>("SELECT count(*)::int v FROM omni_suggestions WHERE status='pending'")).toBe(0);
  });
  it('claims a manual send once and refuses retries after an ambiguous result', async () => {
    await ingest(event('e1')); const id = await conv();
    await asUser(A);
    const out = await scalar<{outbox_id:string}>("SELECT omni_operator('send',$1,$2::jsonb) v",[id,JSON.stringify({body:'Hola',request_key:crypto.randomUUID()})]);
    await system();
    expect(await scalar<unknown>('SELECT omni_outbox_claim($1,$2) v',[A,out.outbox_id])).toMatchObject({body:'Hola'});
    expect(await scalar<unknown>('SELECT omni_outbox_claim($1,$2) v',[A,out.outbox_id])).toBeNull();
    await db.query("SELECT omni_outbox_finish($1,$2,'uncertain',null,'timeout',0)",[A,out.outbox_id]);
    expect(await scalar<unknown>('SELECT omni_outbox_claim($1,$2) v',[A,out.outbox_id])).toBeNull();
    expect(await scalar<unknown>('SELECT omni_outbox_claim($1,$2) v',[B,out.outbox_id])).toBeNull();
  });
  it('blocks free-text sends outside the conservative 24-hour window', async () => {
    await ingest(event('old',{createdAt:'2020-01-01T00:00:00Z'})); const id = await conv();
    await asUser(A);
    const out = await scalar<{outbox_id:string}>("SELECT omni_operator('send',$1,$2::jsonb) v",[id,JSON.stringify({body:'Hola',request_key:crypto.randomUUID()})]);
    await system();
    expect(await scalar<unknown>('SELECT omni_outbox_claim($1,$2) v',[A,out.outbox_id])).toBeNull();
    expect(await scalar<string>('SELECT status v FROM omni_outbox WHERE id=$1',[out.outbox_id])).toBe('failed');
  });
  it('uses bounded catalog evidence for a suggestion and rejects completion after takeover', async () => {
    await ingest(event('e1')); const id = await conv();
    await asUser(A);
    await db.query("SELECT omni_operator('settings',null,'{\"enabled\":true}')");
    await db.query("SELECT omni_operator('control',$1,'{\"control\":\"suggest\"}')",[id]);
    await system(); await ingest(event('e2',{messageId:'m2'}));
    await db.exec("UPDATE omni_suggestions SET available_at=now()-interval '1 second';");
    const task = await scalar<{id:string;question:string}>("SELECT omni_suggestion_worker('claim',$1,$2) v",[A,W]);
    expect(task.question).toContain('pava');
    const ctx = await scalar<{products:Array<Record<string,unknown>>}>(
      "SELECT omni_suggestion_worker('context',$1,$2,$3,$4::jsonb) v",
      [A,W,task.id,JSON.stringify({embedding:Array(384).fill(0.1),model:'Xenova/multilingual-e5-small'})]);
    expect(ctx.products[0]).toMatchObject({name:'Pava',description:'Pava eléctrica',price:12000,availability:'in_stock'});
    expect(JSON.stringify(ctx)).not.toContain('purchase_price');
    await asUser(A);
    await db.query("SELECT omni_operator('control',$1,'{\"control\":\"human\"}')",[id]);
    await system();
    expect(await scalar<unknown>("SELECT omni_suggestion_worker('complete',$1,$2,$3,$4::jsonb) v",
      [A,W,task.id,JSON.stringify({answer:'Hay pavas.'})])).toBeNull();
  });
  it('stores delayed messages without reopening a newer turn', async () => {
    await ingest(event('new'));
    await asUser(A);
    await db.query("SELECT omni_operator('settings',null,'{\"enabled\":true}')");
    await db.query("SELECT omni_operator('control',$1,'{\"control\":\"suggest\"}')",[await conv()]);
    await system();
    await ingest(event('old',{messageId:'old',createdAt:'2020-01-01T00:00:00Z'}));
    expect(await scalar<number>('SELECT count(*)::int v FROM omni_messages')).toBe(2);
    expect(await scalar<number>('SELECT count(*)::int v FROM omni_suggestions')).toBe(0);
  });

  it('imports history without unread counts, new turns or control changes', async () => {
    await ingest(event('live')); const id = await conv();
    await asUser(A);
    await db.query("SELECT omni_operator('settings',null,'{\"enabled\":true}')");
    await db.query("SELECT omni_operator('control',$1,'{\"control\":\"suggest\"}')",[id]);
    await system();
    await ingest(event('history',{messageId:'older',historical:true}));
    expect(await scalar<string>('SELECT control v FROM omni_conversations WHERE id=$1',[id])).toBe('suggest');
    expect(await scalar<number>('SELECT count(*)::int v FROM omni_suggestions')).toBe(0);
    expect(await scalar<number>('SELECT unread v FROM omni_conversations WHERE id=$1',[id])).toBe(1);
  });
  it('requires review for CRM writes and creates one quote with server prices', async () => {
    await ingest(event('e1')); const id = await conv();
    await asUser(A);
    const p = await scalar<{id:string;snapshot:{total:number}}>('SELECT omni_crm_propose($1,\'quote\',$2,$3::jsonb,\'\') v',
      [id,C,JSON.stringify([{productId:P,quantity:2,price:1}])]);
    expect(p.snapshot.total).toBe(24000);
    const result = await scalar<string>('SELECT omni_crm_confirm($1) v',[p.id]);
    expect(await scalar<string>('SELECT omni_crm_confirm($1) v',[p.id])).toBe(result);
    expect((await db.query('SELECT * FROM omni_crm_status($1)',[id])).rows)
      .toMatchObject([{kind:'quote',status:'draft'}]);
    await system();
    expect(await scalar<number>('SELECT count(*)::int v FROM quotes')).toBe(1);
    expect(await scalar<number>('SELECT total::int v FROM quotes')).toBe(24000);
  });
  it('restricts privileged RPCs to service role', async () => {
    expect(await scalar<boolean>("SELECT has_function_privilege('authenticated','omni_ingest(jsonb)','EXECUTE') v")).toBe(false);
    expect(await scalar<boolean>("SELECT has_function_privilege('authenticated','omni_outbox_claim(uuid,uuid)','EXECUTE') v")).toBe(false);
    expect(await scalar<boolean>("SELECT has_function_privilege('anon','omni_crm_confirm(uuid)','EXECUTE') v")).toBe(false);
  });
});

describe('identidad de WhatsApp', () => {
  it('actualiza nombre y teléfono de una conversación existente sin cruzar negocios', async () => {
    await ingest(event('first'));
    await ingest(event('other',{accountId:'acc_b',profileId:'prof_b'}));
    const connection = await scalar<string>("SELECT id v FROM omni_connections WHERE account_id='acc_a'");
    await db.query('SELECT omni_update_contact_identities($1,$2,$3::jsonb)',[
      A,connection,JSON.stringify([{id:'thread',senderName:'Ana',contactPhone:'+5492302555010'}]),
    ]);
    expect(await scalar<string>("SELECT contact_name v FROM omni_conversations WHERE owner_uid=$1",[A])).toBe('Ana');
    expect(await scalar<string>("SELECT contact_phone v FROM omni_conversations WHERE owner_uid=$1",[A])).toBe('+5492302555010');
    expect(await scalar<null>("SELECT contact_phone v FROM omni_conversations WHERE owner_uid=$1",[B])).toBeNull();
    await asUser(A);
    expect(await scalar<number>("SELECT count(*)::int v FROM omni_conversation_list(null,null,'2302555010',0)")).toBe(1);
  });
  it('actualiza datos entrantes y conserva el nombre ante mensajes salientes', async () => {
    await ingest(event('first',{senderName:'Ana',contactPhone:'+5492302555010'}));
    await ingest(event('out',{type:'message.sent',direction:'outgoing',messageId:'out',senderName:'Negocio'}));
    expect(await scalar<string>("SELECT contact_name v FROM omni_conversations WHERE owner_uid=$1",[A])).toBe('Ana');
    await ingest(event('second',{messageId:'second',senderName:'Ana López',contactPhone:'invalid'}));
    expect(await scalar<string>("SELECT contact_name v FROM omni_conversations WHERE owner_uid=$1",[A])).toBe('Ana López');
    expect(await scalar<string>("SELECT contact_phone v FROM omni_conversations WHERE owner_uid=$1",[A])).toBe('+5492302555010');
  });
});

describe('adjuntos privados', () => {
  const M = '50000000-0000-4000-8000-000000000001', K = '60000000-0000-4000-8000-000000000001';
  it('impide usar archivos ajenos o pendientes y registra un único envío', async () => {
    await ingest(event('media')); const id = await conv();
    await db.query("INSERT INTO omni_media_uploads(id,owner_uid,conversation_id,storage_path,filename,mime,size_bytes,kind) VALUES($1,$2,$3,'private/test.jpg','foto.jpg','image/jpeg',100,'image')",[M,A,id]);
    await asUser(A);
    await expect(db.query('SELECT omni_queue_media($1,$2,$3)',[id,M,K])).rejects.toThrow();
  });
  it('encola, reclama y registra el adjunto una sola vez', async () => {
    await ingest(event('media')); const id = await conv();
    await db.query("INSERT INTO omni_media_uploads(id,owner_uid,conversation_id,storage_path,filename,mime,size_bytes,kind,state) VALUES($1,$2,$3,'private/test.jpg','foto.jpg','image/jpeg',100,'image','ready')",[M,A,id]);
    await asUser(A);
    const q=await scalar<{outbox_id:string}>('SELECT omni_queue_media($1,$2,$3) v',[id,M,K]);
    expect(await scalar<{outbox_id:string}>('SELECT omni_queue_media($1,$2,$3) v',[id,M,K])).toEqual(q);
    await system();
    const claim=await scalar<{mediaId:string}>('SELECT omni_outbox_claim($1,$2) v',[A,q.outbox_id]);
    expect(claim.mediaId).toBe(M);
    await db.query("SELECT omni_outbox_finish($1,$2,'accepted','provider123',NULL,0)",[A,q.outbox_id]);
    expect(await scalar<unknown>("SELECT attachments v FROM omni_messages WHERE external_id='provider123'"))
      .toMatchObject([{type:'image',mediaId:M,filename:'foto.jpg'}]);
    await asUser(B);
    await expect(db.query('SELECT omni_queue_media($1,$2,$3)',[id,M,K])).rejects.toThrow();
  });
  it('limita el acceso a archivos y funciones de servicio', async () => {
    expect(await scalar<boolean>("SELECT has_table_privilege('authenticated','omni_media_uploads','SELECT') v")).toBe(false);
    expect(await scalar<boolean>("SELECT has_function_privilege('authenticated','omni_media_attachment(uuid)','EXECUTE') v")).toBe(false);
  });
});
