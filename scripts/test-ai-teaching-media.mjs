import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';

test('private teaching media requires upload, worker ownership and an uncancelled lease',async()=>{
 const db=new PGlite();
 const owner='10000000-0000-4000-8000-000000000001',other='10000000-0000-4000-8000-000000000002',
 worker='20000000-0000-4000-8000-000000000001',foreign='20000000-0000-4000-8000-000000000002';
 const q=async(sql,args=[])=>(await db.query(sql,args)).rows[0]?.x;
 const manage=(action,id=null,kind=null)=>q('SELECT ai_teaching_media_manage($1,$2,$3) x',[action,id,kind]);
 const work=(action,who,id=null,text=null)=>q('SELECT ai_teaching_media_worker($1,$2,$3,$4,$5) x',[action,owner,who,id,text]);
 try{
 await db.exec(`
 CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
 CREATE SCHEMA auth; CREATE SCHEMA storage;
 CREATE TABLE auth.users(id uuid PRIMARY KEY);
 CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.uid',true),'')::uuid $$;
 CREATE FUNCTION omni_owner_for(text) RETURNS uuid LANGUAGE sql AS $$ SELECT auth.uid() $$;
 CREATE FUNCTION business_require_active(uuid) RETURNS void LANGUAGE sql AS $$ SELECT $$;
 CREATE FUNCTION business_module_enabled(uuid,text) RETURNS bool LANGUAGE sql AS $$ SELECT true $$;
 CREATE FUNCTION prevent_suspended_business_writes() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW; END $$;
 CREATE TABLE storage.buckets(id text PRIMARY KEY,name text,public bool,file_size_limit bigint,allowed_mime_types text[]);
 CREATE TABLE storage.objects(bucket_id text,name text,metadata jsonb);
 ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
 CREATE TABLE ai_bridge_devices(id uuid PRIMARY KEY,user_id uuid,revoked_at timestamptz);
 `);
 await db.query('INSERT INTO auth.users VALUES ($1),($2)',[owner,other]);
 await db.query('INSERT INTO ai_bridge_devices VALUES ($1,$2,NULL),($3,$4,NULL)',[worker,owner,foreign,other]);
 await db.exec(await readFile(new URL('../supabase/migrations/20261228222000_ai_private_teaching_media.sql',import.meta.url),'utf8'));
 await db.query("SELECT set_config('test.uid',$1,false)",[owner]);
 const job=await manage('create',null,'audio');
 assert.equal(job.status,'uploading');
 await assert.rejects(manage('queue',job.id),/inválido/);
 assert.equal(await q('SELECT ai_teaching_media_upload_allowed($1) x',[job.path]),true);
 await db.query("INSERT INTO storage.objects VALUES ('ai-teaching-media',$1,'{\"size\":1234}')",[job.path]);
 assert.equal((await manage('queue',job.id)).status,'queued');
 await assert.rejects(work('claim',foreign),/Worker/);
 assert.equal((await work('claim',worker)).id,job.id);
 await assert.rejects(work('complete',foreign,job.id,'Texto'),/Worker/);
 assert.equal((await manage('cancel',job.id)).status,'cancelled');
 await assert.rejects(work('complete',worker,job.id,'Texto'),/cancelado/);
 const next=await manage('create',null,'video');
 await db.query("INSERT INTO storage.objects VALUES ('ai-teaching-media',$1,'{\"size\":1234}')",[next.path]);
 await manage('queue',next.id);await work('claim',worker);
 await work('complete',worker,next.id,'Texto revisable');
 assert.equal((await manage('status',next.id)).text,'Texto revisable');
 const cleanup=await q('SELECT ai_teaching_media_cleanup() x');
 assert.equal(cleanup.length,2);
 await q('SELECT ai_teaching_media_cleanup($1) x',[[job.id,next.id]]);
 assert.deepEqual(await q('SELECT ai_teaching_media_cleanup() x'),[]);
 await db.query("SELECT set_config('test.uid',$1,false)",[other]);
 await assert.rejects(manage('status',next.id),/inválido/);
 }finally{await db.close();}
});
