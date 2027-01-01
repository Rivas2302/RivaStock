import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import {vector} from '@electric-sql/pglite-pgvector';

test('native vision trains only the owner with a vision-capable worker and groups pending messages',async()=>{
 const db=new PGlite({extensions:{vector}});
 const owner='10000000-0000-4000-8000-000000000001',other='10000000-0000-4000-8000-000000000002',
 worker='20000000-0000-4000-8000-000000000001',foreign='20000000-0000-4000-8000-000000000002',
 conv='30000000-0000-4000-8000-000000000001', otherConv='30000000-0000-4000-8000-000000000002';
 const q=async(sql,args=[])=>(await db.query(sql,args)).rows[0]?.x;
 const work=(name,action,who=worker,id=null,reply=null)=>q('SELECT '+name+'($1,$2,$3,$4,$5) x',[action,owner,who,id,reply]);
 try{
 await db.exec(`
 CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
 CREATE SCHEMA auth; CREATE SCHEMA storage; CREATE SCHEMA extensions; CREATE EXTENSION vector WITH SCHEMA extensions;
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
 CREATE TABLE omni_messages(id uuid DEFAULT gen_random_uuid(),owner_uid uuid,conversation_id uuid,direction text,status text,body text,occurred_at timestamptz);
 CREATE TABLE omni_conversations(id uuid PRIMARY KEY,owner_uid uuid,control text,version bigint);
 CREATE TABLE omni_suggestions(id uuid PRIMARY KEY,owner_uid uuid,conversation_id uuid,version bigint,status text,worker_id uuid,lease_until timestamptz,available_at timestamptz,sources jsonb,answer text);
 CREATE TABLE omni_settings(owner_uid uuid,suggestions_enabled boolean,agent_multimedia_enabled boolean,agent_text_model text,auto_reply_enabled boolean,agent_fallback text);
 CREATE TABLE ai_unified_attention(owner_uid uuid,enabled boolean);
 CREATE TABLE omni_agent_media_workers(worker_id uuid PRIMARY KEY,owner_uid uuid,last_seen_at timestamptz);
 CREATE FUNCTION omni_agent_media_list(uuid,uuid) RETURNS jsonb LANGUAGE sql AS $$ SELECT '[]'::jsonb $$;
 CREATE FUNCTION omni_agent_normalize(text) RETURNS text LANGUAGE sql AS $$ SELECT lower($1) $$;
 `);
 await db.query('INSERT INTO auth.users VALUES ($1),($2)',[owner,other]);
 await db.query('INSERT INTO ai_bridge_devices VALUES ($1,$2,NULL),($3,$4,NULL)',[worker,owner,foreign,other]);
 await db.exec(await readFile(new URL('../supabase/migrations/20261228222000_ai_private_teaching_media.sql',import.meta.url),'utf8'));
 const base=await readFile(new URL('../supabase/migrations/20261228190000_omni_chat_training.sql',import.meta.url),'utf8');
 const marker='GRANT EXECUTE ON FUNCTION public.omni_training_worker(text,uuid,uuid,uuid,text) TO service_role;';
 await db.exec(base.slice(0,base.indexOf(marker)+marker.length)+'\nCOMMIT;');
 await db.exec('ALTER TABLE omni_agent_training_turns ADD COLUMN source_suggestion_id uuid; ALTER TABLE omni_agent_training_turns ADD UNIQUE(owner_uid,id);');
 const multi=await readFile(new URL('../supabase/migrations/20261228226000_ai_multiple_teaching_proposals.sql',import.meta.url),'utf8');
 await db.exec(multi.slice(0,multi.indexOf('ALTER FUNCTION omni_training_manage('))+'\nCOMMIT;');
 await db.exec(await readFile(new URL('../supabase/migrations/20270101181117_ai_native_vision_conversation.sql',import.meta.url),'utf8'));
 await db.query("SELECT set_config('test.uid',$1,false)",[owner]);
 await assert.rejects(q('SELECT ai_training_image_create() x'),/Bridge/);
 assert.equal(await work('ai_training_vision_worker','claim'),null);
 const job=await q('SELECT ai_training_image_create() x');
 assert.equal(await q('SELECT ai_teaching_media_upload_allowed($1) x',[job.path]),true);
 await assert.rejects(q("SELECT ai_training_image_submit($1,'Analizar captura') x",[job.id]),/Imagen/);
 await db.query("INSERT INTO storage.objects VALUES ('ai-teaching-media',$1,'{\"size\":1234,\"mimetype\":\"image/png\"}')",[job.path]);
 // Foreign owner cannot attach or access the file.
 await db.query("SELECT set_config('test.uid',$1,false)",[other]);
 assert.equal(await q('SELECT ai_teaching_media_upload_allowed($1) x',[job.path]),false);
 await assert.rejects(q("SELECT ai_training_image_submit($1,'Analizar captura') x",[job.id]),/Imagen/);
 await db.query("SELECT set_config('test.uid',$1,false)",[owner]);
 const turns=await q("SELECT ai_training_image_submit($1,'Analizar captura') x",[job.id]);
 const id=turns[0].id;assert.equal(turns[0].image_attached,true);
 assert.equal(await q('SELECT ai_teaching_media_upload_allowed($1) x',[job.path]),false);
 assert.equal(await work('omni_training_worker','claim'),null);
 assert.equal(await q("SELECT ai_teaching_media_worker('claim',$1,$2) x",[owner,worker]),null);
 await assert.rejects(work('ai_training_vision_worker','claim',foreign),/Worker/);
 const claim=await work('ai_training_vision_worker','claim');
 assert.equal(claim.id,id);assert.equal(claim.image_path,job.path);
 assert.equal(claim.instruction,'Analizar captura');
 assert.equal(await q('SELECT ai_teaching_media_cleanup() x').then(x=>x.length),0);
 await work('ai_training_vision_worker','complete',worker,id,JSON.stringify({reply:'Veo el problema',proposal:'Consultar stock vivo'}));
 assert.equal(await q("SELECT status x FROM omni_agent_training_turns WHERE id=$1",[id]),'proposed');
 assert.equal((await q('SELECT ai_teaching_media_cleanup() x'))[0].path,job.path);
 // Eight separate fragments, a previous answered turn, and another tenant.
 await db.query("INSERT INTO omni_conversations VALUES ($1,$2,'suggest',1),($3,$4,'suggest',1)",[conv,owner,otherConv,other]);
 await db.query("INSERT INTO omni_messages(owner_uid,conversation_id,direction,status,body,occurred_at) VALUES ($1,$2,'incoming','received','old',now()-interval '12 minutes'),($1,$2,'outgoing','sent','answered',now()-interval '11 minutes'),($3,$4,'incoming','received','other tenant',now())",[owner,conv,other,otherConv]);
 for(let i=0;i<8;i++)await db.query("INSERT INTO omni_messages(owner_uid,conversation_id,direction,status,body,occurred_at) VALUES ($1,$2,'incoming','received',$3,now()+($4::int*interval '1 second'))",[owner,conv,'fragment '+i,i]);
 assert.equal(await q('SELECT ai_omni_pending_question($1,$2) x',[owner,conv]),Array.from({length:8},(_,i)=>'fragment '+i).join('\n'));
 assert.equal(await q('SELECT ai_omni_pending_question($1,$2) x',[owner,otherConv]),null);
 await db.query("INSERT INTO omni_settings VALUES ($1,true,false,'codex-luna',false,'fallback')",[owner]);
 await db.query("INSERT INTO omni_suggestions(id,owner_uid,conversation_id,version,status,available_at) VALUES(gen_random_uuid(),$1,$2,1,'pending',now())",[owner,conv]);
 const task=await q("SELECT omni_suggestion_worker('claim',$1,$2) x",[owner,worker]);
 assert.equal(task.question,Array.from({length:8},(_,i)=>'fragment '+i).join('\n'));
 assert.ok(task.history.some(x=>x.text==='answered'));

 await db.exec(`
 CREATE TABLE ai_jobs(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid,status text);
 CREATE TABLE ai_chat_agent_bindings(owner_uid uuid,chat_id uuid);
 CREATE FUNCTION ai_send_chat_message(uuid,text,text,boolean,boolean,text,text,uuid) RETURNS jsonb
 LANGUAGE plpgsql AS $$ DECLARE j uuid; BEGIN
 INSERT INTO ai_jobs(user_id,status) VALUES(auth.uid(),'pending') RETURNING id INTO j;
 RETURN jsonb_build_object('chat_id',gen_random_uuid(),'job',jsonb_build_object('id',j)); END $$;
 `);
 await db.exec(await readFile(new URL('../supabase/migrations/20270101181218_ai_chat_native_images.sql',import.meta.url),'utf8'));
 const image=await q('SELECT ai_training_image_create() x');
 await db.query("INSERT INTO storage.objects VALUES ('ai-teaching-media',$1,'{\"size\":1234,\"mimetype\":\"image/png\"}')",[image.path]);
 const send=(id)=>q("SELECT ai_send_chat_image_message($1,gen_random_uuid(),'codex','Analizar',false,false,'gpt-6-luna','low',NULL) x",[id]);
 await db.query("SELECT set_config('test.uid',$1,false)",[other]);
 await assert.rejects(send(image.id),/Imagen/);
 await db.query("SELECT set_config('test.uid',$1,false)",[owner]);
 const sent=await send(image.id);
 assert.equal(await q('SELECT image_job_id x FROM ai_chat_image_links WHERE job_id=$1',[sent.job.id]),image.id);
 await db.query("UPDATE ai_jobs SET status='completed' WHERE id=$1",[sent.job.id]);
 assert.equal(await q('SELECT status x FROM ai_teaching_media_jobs WHERE id=$1',[image.id]),'ready');
 assert.ok((await q('SELECT ai_teaching_media_cleanup() x')).some(x=>x.path===image.path));
 }finally{await db.close();}
});
