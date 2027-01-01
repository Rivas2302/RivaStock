import {normalizeZernioV2} from '../supabase/functions/_shared/omnichannel.ts';
import test,{before,after,beforeEach} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {isAbsolute} from 'node:path';
const moduleName=process.env.PGLITE_MODULE || '@electric-sql/pglite';
const {PGlite}=await import(isAbsolute(moduleName)?pathToFileURL(moduleName).href:moduleName);
const owner='10000000-0000-4000-8000-000000000001',other='10000000-0000-4000-8000-000000000002';
const worker='20000000-0000-4000-8000-000000000001',customer='30000000-0000-4000-8000-000000000001';
const conversation='40000000-0000-4000-8000-000000000001',suggestion='50000000-0000-4000-8000-000000000001';
const msg='60000000-0000-4000-8000-000000000001';
let db;
const query=async(sql,args=[]) => (await db.query(sql,args)).rows;
const scalar=async(sql,args=[]) => (await query(sql,args))[0]?.r;
const workerCall=(action,id=null,token=null,result={})=>scalar(
  'SELECT omni_memory_worker($1,$2,$3,$4,$5,$6::jsonb) r',[action,owner,worker,id,token,JSON.stringify(result)]);
const panel=(action,payload={},who=owner,conv=conversation)=>db.transaction(async tx=>{
  await tx.query("SELECT set_config('app.uid',$1,true)",[who]);
  return (await tx.query('SELECT omni_memory_panel($1,$2,$3::jsonb) r',[action,conv,JSON.stringify(payload)])).rows[0].r;
});
const result=(id=msg,quote='Mi dirección es San Martín 123',value='San Martín 123')=>({
  brief:{need:'Consulta por entrega',discussed:'Se habló de entrega',agreed:'',pending:'Confirmar entrega'},
  facts:[{key:'address',value,quote,message_id:id,verification:'confirmed'}],
  notes:[{category:'seguimiento',body:'Confirmar entrega',quote,message_id:id,verification:'unverified'}],
});
before(async()=>{
  db=new PGlite();
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE SCHEMA auth; CREATE SCHEMA extensions;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('app.uid',true),'')::uuid $$;
    CREATE FUNCTION omni_owner_for(text) RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT auth.uid() $$;
    CREATE FUNCTION has_permission(uuid,text,text) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT true $$;
    CREATE FUNCTION business_require_active(uuid) RETURNS void LANGUAGE plpgsql AS $$ BEGIN RETURN; END $$;
    CREATE FUNCTION prevent_suspended_business_writes() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW; END $$;
    CREATE TABLE auth.users(id uuid PRIMARY KEY);
    CREATE TABLE customers(id uuid PRIMARY KEY,user_id uuid,name text DEFAULT 'Cliente de prueba');
    CREATE TABLE ai_bridge_devices(id uuid PRIMARY KEY,user_id uuid,revoked_at timestamptz);
    CREATE TABLE omni_conversations(id uuid PRIMARY KEY,owner_uid uuid,customer_id uuid,control text,version bigint,channel text,
      UNIQUE(owner_uid,id));
    CREATE TABLE omni_messages(id uuid PRIMARY KEY,owner_uid uuid,conversation_id uuid,direction text,body text,status text,
      occurred_at timestamptz, FOREIGN KEY(owner_uid,conversation_id) REFERENCES omni_conversations(owner_uid,id) ON DELETE CASCADE);
    CREATE TABLE omni_notes(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),owner_uid uuid,conversation_id uuid,
      actor_uid uuid,body text,created_at timestamptz DEFAULT now(),
      FOREIGN KEY(owner_uid,conversation_id) REFERENCES omni_conversations(owner_uid,id) ON DELETE CASCADE);
    CREATE TABLE omni_conversation_memory(owner_uid uuid,conversation_id uuid,summary text NOT NULL,
      summarized_message_count integer NOT NULL,updated_at timestamptz DEFAULT now(),PRIMARY KEY(owner_uid,conversation_id),
      FOREIGN KEY(owner_uid,conversation_id) REFERENCES omni_conversations(owner_uid,id) ON DELETE CASCADE);
    CREATE TABLE omni_suggestions(id uuid PRIMARY KEY,owner_uid uuid,conversation_id uuid,worker_id uuid,lease_until timestamptz,
      status text,version bigint,sources jsonb);
    CREATE TABLE omni_outbox(id uuid PRIMARY KEY,owner_uid uuid,conversation_id uuid,auto_suggestion_id uuid,status text,error_code text);
    CREATE TABLE omni_crm_proposals(owner_uid uuid,conversation_id uuid,kind text,status text,result_id uuid);
    CREATE TABLE ai_customer_memory_policy(owner_uid uuid PRIMARY KEY,enabled boolean,updated_at timestamptz DEFAULT now());
    CREATE TABLE ai_customer_preferences(owner_uid uuid,customer_id uuid,key text,value text,source_message_id uuid,
      blocked boolean,observed_at timestamptz,expires_at timestamptz);
    CREATE FUNCTION ai_customer_preference_capture() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;
    CREATE TRIGGER ai_customer_preference_capture AFTER INSERT ON omni_messages FOR EACH ROW EXECUTE FUNCTION ai_customer_preference_capture();
    CREATE FUNCTION ai_customer_preferences_manage(text,uuid DEFAULT NULL,text DEFAULT NULL,text DEFAULT NULL) RETURNS jsonb
      LANGUAGE plpgsql AS $$ DECLARE v boolean; BEGIN
        IF $1 IN ('enable','disable') THEN INSERT INTO ai_customer_memory_policy(owner_uid,enabled) VALUES(auth.uid(),$1='enable')
          ON CONFLICT(owner_uid) DO UPDATE SET enabled=excluded.enabled; END IF;
        SELECT enabled INTO v FROM ai_customer_memory_policy WHERE owner_uid=auth.uid();
        RETURN jsonb_build_object('enabled',coalesce(v,false),'preferences','[]'::jsonb); END $$;
    CREATE FUNCTION ai_customer_preferences_read(uuid,uuid) RETURNS jsonb LANGUAGE sql AS $$ SELECT '[]'::jsonb $$;
    CREATE FUNCTION ai_teaching_rules(uuid,text) RETURNS jsonb LANGUAGE sql AS $$ SELECT '[]'::jsonb $$;
    CREATE FUNCTION ai_omni_semantic_context(uuid,uuid,uuid,jsonb,jsonb) RETURNS jsonb LANGUAGE sql AS $$
      SELECT jsonb_build_object('semantic_plan',jsonb_build_object('audience','unknown','locality',''),
        'task_state',jsonb_build_object('tarifa_envio','TARIFA_ENVIO_LOCAL_VERIFICADA'),'rules','[]'::jsonb) $$;
  `);
  await db.exec(await readFile(new URL('../supabase/migrations/20270101223000_omni_customer_intelligence.sql',import.meta.url),'utf8'));
},{timeout:60000});
after(async()=>{await db?.close();});
beforeEach(async()=>{
  await db.exec('TRUNCATE auth.users CASCADE; TRUNCATE omni_conversations,customers,ai_bridge_devices,ai_customer_memory_policy,ai_customer_preferences,omni_suggestions,omni_outbox,omni_crm_proposals CASCADE;');
  await db.query('INSERT INTO auth.users VALUES($1),($2)',[owner,other]);
  await db.query('INSERT INTO customers(id,user_id) VALUES($1,$2)',[customer,owner]);
  await db.query('INSERT INTO ai_bridge_devices VALUES($1,$2,NULL)',[worker,owner]);
  await db.query("INSERT INTO omni_conversations VALUES($1,$2,$3,'suggest',1,'whatsapp')",[conversation,owner,customer]);
  await db.query("INSERT INTO omni_crm_proposals VALUES($1,$2,'link','confirmed',$3)",[owner,conversation,customer]);
  await db.query('INSERT INTO ai_customer_memory_policy(owner_uid,enabled) VALUES($1,true)',[owner]);
  await db.query("INSERT INTO omni_messages VALUES($1,$2,$3,'incoming','Mi dirección es San Martín 123','received',now())",[msg,owner,conversation]);
  await db.query("INSERT INTO omni_suggestions(id,owner_uid,conversation_id,worker_id,lease_until,status,version) VALUES($1,$2,$3,$4,now()+interval '5 minutes','processing',1)",[suggestion,owner,conversation,worker]);
});
test('persists facts, private notes and brief; returns no notes to the answer path',async()=>{
  const job=await workerCall('claim');assert.equal(job.linked,true);assert.equal(job.messages[0].id,msg);
  assert.equal((await workerCall('write',conversation,job.token,result())).stored,true);
  const view=await panel('read');assert.equal(view.facts[0].value,'San Martín 123');
  assert.equal(view.notes[0].origin,'ai');assert.equal(view.brief.pending,'Confirmar entrega');
  const context=await scalar('SELECT omni_memory_answer_context($1,$2,$3) r',[owner,worker,suggestion]);
  assert.equal(context.facts[0].value,'San Martín 123');assert.equal('notes' in context,false);
  assert.equal(await workerCall('claim'),null);
});
test('human correction and block survive a restarted worker and newer messages',async()=>{
  let job=await workerCall('claim');await workerCall('write',conversation,job.token,result());
  await panel('fact_set',{key:'address',value:'San Martín 456'});
  const second='60000000-0000-4000-8000-000000000002';
  await db.query("INSERT INTO omni_messages VALUES($1,$2,$3,'incoming','Mi dirección es San Martín 789','received',now()+interval '1 second')",[second,owner,conversation]);
  job=await workerCall('claim');assert.equal(job.facts[0].protected,true);
  await workerCall('write',conversation,job.token,result(second,'Mi dirección es San Martín 789','San Martín 789'));
  assert.equal((await panel('read')).facts[0].value,'San Martín 456');
  await panel('fact_block',{key:'address'});assert.equal((await panel('read')).facts[0].blocked,true);
});
test('superseded leases cannot write and retries are durable',async()=>{
  const job=await workerCall('claim');
  await db.query("INSERT INTO omni_messages VALUES(gen_random_uuid(),$1,$2,'incoming','Ahora vivo en otra dirección','received',now()+interval '1 second')",[owner,conversation]);
  assert.equal((await workerCall('write',conversation,job.token,result())).stored,false);
  const next=await workerCall('claim');await workerCall('fail',conversation,next.token);
  assert.equal(await workerCall('claim'),null);
});
test('rejects cross-tenant access and unsupported evidence; notes deduplicate and remain editable',async()=>{
  await assert.rejects(()=>panel('read',{},other));
  await assert.rejects(()=>scalar('SELECT omni_memory_worker($1,$2,$3) r',['claim',other,worker]));
  const job=await workerCall('claim');const bad=result();bad.facts[0].quote='Texto inexistente';
  await workerCall('write',conversation,job.token,bad);
  let view=await panel('read');assert.equal(view.facts.length,0);const note=view.notes[0];
  await panel('note_edit',{...note,body:'Seguimiento corregido',pinned:true,resolved:true});
  view=await panel('read');assert.equal(view.notes[0].pinned,true);assert.equal(view.notes[0].resolved,true);
  await panel('note_delete',{id:note.id});assert.equal((await panel('read')).notes.length,0);
});
test('confirmed CRM link required across visits and disabled memory clears private facts',async()=>{
  const job=await workerCall('claim');await workerCall('write',conversation,job.token,result());
  const second='40000000-0000-4000-8000-000000000002';
  await db.query("INSERT INTO omni_conversations VALUES($1,$2,$3,'suggest',1,'instagram')",[second,owner,customer]);
  let view=await panel('read',{},owner,second);assert.equal(view.linked,false);assert.equal(view.facts.length,0);
  await db.query("INSERT INTO omni_crm_proposals VALUES($1,$2,'link','confirmed',$3)",[owner,second,customer]);
  view=await panel('read',{},owner,second);assert.equal(view.facts[0].value,'San Martín 123');
  await db.query('UPDATE ai_customer_memory_policy SET enabled=false WHERE owner_uid=$1',[owner]);
  assert.equal((await panel('read')).facts.length,0);assert.equal(await workerCall('claim'),null);
});
test('message deletion invalidates AI-derived data and permissions remain private',async()=>{
  const job=await workerCall('claim');await workerCall('write',conversation,job.token,result());
  await db.query('DELETE FROM omni_messages WHERE id=$1',[msg]);
  const view=await panel('read');assert.equal(view.facts.length,0);assert.equal(view.notes.length,0);
  assert.deepEqual(view.brief,{});
  const grants=await query("SELECT has_table_privilege('authenticated','ai_customer_facts','SELECT') r");
  assert.equal(grants[0].r,false);
});
test('updates a pending AI note once and preserves an operator-edited brief',async()=>{
  let job=await workerCall('claim');await workerCall('write',conversation,job.token,result());
  const original=await panel('read');
  await panel('brief_set',{brief:{need:'Resumen revisado',discussed:'',agreed:'',pending:''}});
  await db.query("INSERT INTO omni_messages VALUES(gen_random_uuid(),$1,$2,'outgoing','Entrega confirmada','sent',now()+interval '1 second')",[owner,conversation]);
  job=await workerCall('claim');
  const update=result();update.facts=[];
  const m=job.messages.at(-1);
  update.notes=[{existing_id:original.notes[0].id,category:'seguimiento',body:'Entrega confirmada',
    quote:m.body,message_id:m.id,verification:'confirmed',resolved:true}];
  await workerCall('write',conversation,job.token,update);
  const view=await panel('read');assert.equal(view.notes.length,1);assert.equal(view.notes[0].resolved,true);
  assert.equal(view.brief.need,'Resumen revisado');
});
test('confirmed links share facts across the three channel types without mixing tenants',async()=>{
  const job=await workerCall('claim');await workerCall('write',conversation,job.token,result());
  for(const [i,channel] of ['instagram','facebook'].entries()){
    const id='40000000-0000-4000-8000-00000000000'+(i+2);
    await db.query("INSERT INTO omni_conversations VALUES($1,$2,$3,'human',1,$4)",[id,owner,customer,channel]);
    await db.query("INSERT INTO omni_crm_proposals VALUES($1,$2,'link','confirmed',$3)",[owner,id,customer]);
    assert.equal((await panel('read',{},owner,id)).facts[0].value,'San Martín 123');
    await assert.rejects(()=>panel('read',{},other,id));
  }
});
test('confirmed customer type and locality inform routing without authorizing a shipping price',async()=>{
  await panel('fact_set',{key:'customer_type',value:'revendedor'});
  await panel('fact_set',{key:'locality',value:'General Pico'});
  // Corrections invalidate older suggestions. Simulate a newly claimed turn.
  await db.query("UPDATE omni_suggestions SET status='processing',worker_id=$1,lease_until=now()+interval '5 minutes' WHERE id=$2",[worker,suggestion]);
  const plan={audience:'wholesale',audienceQuote:'',locality:'General Pico',localityQuote:''};
  const r=await scalar('SELECT ai_omni_semantic_context($1,$2,$3,$4::jsonb,$5::jsonb) r',
    [owner,worker,suggestion,'{}',JSON.stringify(plan)]);
  assert.equal(r.semantic_plan.audience,'wholesale');assert.equal(r.semantic_plan.locality,'General Pico');
  assert.equal(r.task_state.tarifa_envio,undefined);
});

test('enabling memory queues existing conversations for the owner only',async()=>{
  await db.query('UPDATE ai_customer_memory_policy SET enabled=false WHERE owner_uid=$1',[owner]);
  const otherConv='40000000-0000-4000-8000-000000000002';
  await db.query("INSERT INTO omni_conversations VALUES($1,$2,NULL,'suggest',1,'instagram')",[otherConv,other]);
  await db.query("INSERT INTO omni_messages VALUES($1,$2,$3,'incoming','Consulta de prueba','received',now())",
    ['60000000-0000-4000-8000-000000000002',other,otherConv]);
  await db.query('UPDATE ai_customer_memory_policy SET enabled=true WHERE owner_uid=$1',[owner]);
  const job=await workerCall('claim');
  assert.equal(job.conversation_id,conversation);
  assert.equal(job.messages[0].id,msg);
  const jobs=await query('SELECT owner_uid FROM omni_memory_jobs');
  assert.ok(jobs.every(x=>x.owner_uid===owner));
});
test('real Zernio normalization feeds private memory for WhatsApp, Instagram and Messenger fixtures',async()=>{
  const initial=await workerCall('claim');
  await workerCall('write',conversation,initial.token,result());
  for(const [index,channel] of ['whatsapp','instagram','facebook'].entries()){
    const suffix=String(index+2).padStart(3,'0');
    const conv='40000000-0000-4000-8000-000000000'+suffix;
    const ids=[1,2].map(n=>'60000000-0000-4000-8000-00000000'+suffix+String(n));
    await db.query("INSERT INTO omni_conversations VALUES($1,$2,$3,'suggest',1,$4)",[conv,owner,customer,channel]);
    await db.query("INSERT INTO omni_crm_proposals VALUES($1,$2,'link','confirmed',$3)",[owner,conv,customer]);
    for(let n=0;n<2;n++){
      const event=normalizeZernioV2({apiVersion:2,id:'event-'+n,type:'message.received',
        createdAt:'2027-01-01T12:00:00Z',data:{object:{accountId:'test-account',platform:channel,
          conversationId:'test-conversation',id:'test-message-'+n,direction:'incoming',
          participantName:'Ana',participantPhone:'+5492302123456',
          message:n?'Mi dirección es San Martín 123':'Hola'}}});
      assert.equal(event?.channel,channel);
      assert.equal(event?.contactPhone,channel==='whatsapp'?'+5492302123456':null);
      await db.query("INSERT INTO omni_messages VALUES($1,$2,$3,'incoming',$4,'received',now())",
        [ids[n],owner,conv,event.text]);
    }
    const job=await workerCall('claim');
    assert.equal(job.conversation_id,conv);assert.equal(job.messages.length,2);
    assert.equal((await workerCall('write',conv,job.token,result(ids[1]))).stored,true);
    const view=await panel('read',{},owner,conv);
    assert.equal(view.notes[0].source_message_id,ids[1]);
  }
});
test('foreground work defers memory without consuming retry attempts',async()=>{
  const job=await workerCall('claim');
  assert.equal((await workerCall('defer',conversation,job.token)).stored,true);
  const row=(await query('SELECT state,attempts,lease_token FROM omni_memory_jobs WHERE owner_uid=$1',[owner]))[0];
  assert.equal(row.state,'pending');assert.equal(row.attempts,0);assert.equal(row.lease_token,null);
  assert.equal((await workerCall('write',conversation,job.token,result())).stored,false);
  await db.query('UPDATE omni_memory_jobs SET available_at=now() WHERE owner_uid=$1',[owner]);
  const next=await workerCall('claim');
  assert.notEqual(next.token,job.token);
  assert.equal((await workerCall('write',conversation,next.token,result())).stored,true);
});