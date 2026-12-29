import {readFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {it} from 'vitest';

it('keeps omnichannel context isolated and resolves stock followups', async () => {
const db=new PGlite();
const owner='11111111-1111-4111-8111-111111111111',cid='22222222-2222-4222-8222-222222222222';
const q=async(s,p=[]) => (await db.query(s,p)).rows;
try {
await db.exec(`
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT '${owner}'::uuid $$;
CREATE FUNCTION public.omni_owner_for(text) RETURNS uuid LANGUAGE sql AS $$ SELECT auth.uid() $$;
CREATE FUNCTION public.kb_unaccent(text) RETURNS text LANGUAGE sql IMMUTABLE AS $$ SELECT translate($1,'\u00e1\u00e9\u00ed\u00f3\u00fa\u00fc\u00f1\u00c1\u00c9\u00cd\u00d3\u00da\u00dc\u00d1','aeiouunAEIOUUN') $$;
CREATE TABLE products(id uuid primary key,user_id uuid,name text,category text,description text,stock int,catalog_only boolean,sale_price numeric,image_url text,images text[]);
CREATE TABLE omni_settings(owner_uid uuid primary key,suggestions_enabled boolean default true,auto_reply_enabled boolean default true,auto_reply_since timestamptz default now());
CREATE TABLE omni_conversations(id uuid primary key,owner_uid uuid,connection_id uuid,external_id text,control text,version bigint,last_at timestamptz);
CREATE TABLE omni_connections(id uuid primary key,owner_uid uuid,account_id text,channel text,status text);
CREATE TABLE omni_messages(id uuid primary key default gen_random_uuid(),conversation_id uuid,direction text,body text,status text,occurred_at timestamptz default now());
CREATE TABLE omni_suggestions(id uuid primary key default gen_random_uuid(),owner_uid uuid,conversation_id uuid,version bigint,status text default 'pending',created_at timestamptz default now(),available_at timestamptz default now(),lease_until timestamptz,worker_id uuid,answer text,sources jsonb default '{}');
CREATE TABLE omni_outbox(id uuid primary key default gen_random_uuid(),owner_uid uuid,conversation_id uuid,actor_uid uuid,request_key uuid,body text,status text default 'pending',provider_message_id text,attempts int default 0,available_at timestamptz default now(),lease_until timestamptz,error_code text,created_at timestamptz default now(),media_id uuid,reply_to_external_id text,reply_to_platform_id text,reply_preview jsonb,forwarded boolean default false,forward_group uuid,forward_order int,auto_suggestion_id uuid,unique(owner_uid,request_key));
CREATE UNIQUE INDEX omni_outbox_auto_suggestion_uidx ON omni_outbox(owner_uid,auto_suggestion_id) WHERE auto_suggestion_id IS NOT NULL;
CREATE TABLE omni_audit(owner_uid uuid,actor_uid uuid,action text,subject_id text);
`);
await db.exec(await readFile(new URL('../../../supabase/migrations/20261228013319_omni_agent_stock_training.sql',import.meta.url),'utf8'));
await q('insert into omni_settings(owner_uid) values($1)',[owner]);
await q('select omni_agent_settings($1)',[JSON.stringify({fullStock:true,shareImages:true,greeting:'Hola',fallback:'Contame mas',faq:[{question:'Hacen env\u00edos',answer:'Si, hacemos envios.'}]})]);
await db.exec(`
insert into products(id,user_id,name,category,stock,catalog_only,sale_price,image_url,images) values
('33333333-3333-4333-8333-333333333333','${owner}','Joystick PS3 negro','Gaming',4,false,12480,'https://test.supabase.co/storage/v1/object/public/a/ps3.jpg',null),
('44444444-4444-4444-8444-444444444444','${owner}','Joystick PS3 azul','Gaming',1,false,13000,'https://test.supabase.co/storage/v1/object/public/a/ps3b.jpg',null),
('55555555-5555-4555-8555-555555555555','${owner}','Joystick PS4','Gaming',2,false,20000,null,null),
('66666666-6666-4666-8666-666666666666','${owner}','Joystick PS3 agotado','Gaming',0,false,100,null,null),
('77777777-7777-4777-8777-777777777777','88888888-8888-4888-8888-888888888888','Joystick PS3 ajeno','Gaming',2,false,99,null,null);
insert into omni_connections values ('99999999-9999-4999-8999-999999999999','${owner}','account','whatsapp','connected');
insert into omni_conversations values ('${cid}','${owner}','99999999-9999-4999-8999-999999999999','customer','suggest',1,now());
insert into omni_messages(conversation_id,direction,body,status) values ('${cid}','incoming','Hola necesito un joystick PS3 barato','received');`);
let r=(await q('select omni_agent_preview($1) r',['Hola necesito un joystick PS3 barato']))[0].r;
assert.equal(r.products.length,2); assert.match(r.answer,/12.480/); assert(!JSON.stringify(r).includes('ajeno'));
assert.equal((await q('select omni_agent_preview($1) r',['Hacen envios']))[0].r.answer,'Si, hacemos envios.');
await q('insert into omni_suggestions(owner_uid,conversation_id,version) values($1,$2,1)',[owner,cid]);
assert.equal((await q('select status from omni_suggestions'))[0].status,'ready');
await q('update omni_suggestions set available_at=now()');
await q('select * from omni_auto_prepare($1)',[owner]);
let out=await q('select * from omni_outbox order by auto_image_order'); assert.equal(out.length,2);
let claim=(await q('select omni_outbox_claim($1,$2) r',[owner,out[0].id]))[0].r;
assert.match(claim.productImageUrl,/ps3.jpg/);
await q("update omni_outbox set status='accepted' where id=$1",[out[0].id]);
await q('update omni_outbox set available_at=now() where id=$1',[out[1].id]);
assert.match((await q('select omni_outbox_claim($1,$2) r',[owner,out[1].id]))[0].r.productImageUrl,/ps3b.jpg/);
await q("update omni_conversations set control='human',version=2");
await q("update omni_outbox set status='pending' where id=$1",[out[1].id]);
assert.equal((await q('select omni_outbox_claim($1,$2) r',[owner,out[1].id]))[0].r,null);
await db.exec(`
CREATE SCHEMA extensions;
CREATE TABLE ai_bridge_devices(id uuid primary key,user_id uuid,revoked_at timestamptz,last_seen_at timestamptz default now());
ALTER TABLE omni_messages ADD COLUMN owner_uid uuid,ADD COLUMN attachments jsonb DEFAULT '[]',ADD COLUMN external_id text;
INSERT INTO ai_bridge_devices(id,user_id,revoked_at) VALUES ('88888888-8888-4888-8888-888888888888','${owner}',NULL);
`);
await db.exec(await readFile(new URL('../../../supabase/migrations/20261228015137_omni_agent_multimedia.sql',import.meta.url),'utf8'));
await db.exec(await readFile(new URL('../../../supabase/migrations/20261228030256_omni_agent_product_pages.sql',import.meta.url),'utf8'));
await db.exec(await readFile(new URL('../../../supabase/migrations/20261228032947_omni_agent_conversation_memory.sql',import.meta.url),'utf8'));
await db.exec(await readFile(new URL('../../../supabase/migrations/20261228103001_omni_agent_codex_model.sql',import.meta.url),'utf8'));
assert.equal((await q('select agent_text_model m from omni_settings where owner_uid=$1',[owner]))[0].m,'codex-luna');
await q("update omni_conversations set control='suggest',version=3");
await q("update omni_messages set owner_uid=$1,attachments='[{\"index\":0,\"type\":\"audio\"}]',external_id='msg' where conversation_id=$2",[owner,cid]);
const worker='88888888-8888-4888-8888-888888888888';
await q("select omni_suggestion_worker('claim_v2',$1,$2)",[owner,worker]);
assert.equal((await q('select count(*)::int n from omni_agent_media_workers'))[0].n,0);
await q('update omni_settings set agent_multimedia_enabled=true where owner_uid=$1',[owner]);
await q("select omni_suggestion_worker('claim_v2',$1,$2)",[owner,worker]);
await q('insert into omni_suggestions(owner_uid,conversation_id,version) values($1,$2,3)',[owner,cid]);
let mediaClaim=(await q("select omni_suggestion_worker('claim_v2',$1,$2) r",[owner,worker]))[0].r;
assert.equal(mediaClaim.media[0].kind,'audio');
assert.equal((await q('select omni_agent_media_ref($1,$2,$3,$4,0) r',[owner,worker,mediaClaim.id,mediaClaim.media[0].messageId]))[0].r.attachment.type,'audio');
assert.equal((await q('select omni_agent_media_ref($1,$2,$3,$4,0) r',['88888888-8888-4888-8888-888888888888',worker,mediaClaim.id,mediaClaim.media[0].messageId]))[0].r,null);

const pageCid='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
await q("insert into omni_conversations values ($1,$2,'99999999-9999-4999-8999-999999999999','customer2','suggest',1,now())",[pageCid,owner]);
for(let i=1;i<=25;i++) {
  await q("insert into products(id,user_id,name,category,stock,catalog_only,sale_price,image_url) values(gen_random_uuid(),$1,$2,'Audio',1,false,$3,$4)",
    [owner,'Auricular Modelo '+String(i).padStart(2,'0'),1000+i,'https://test.supabase.co/storage/v1/object/public/a/p'+i+'.jpg']);
}
await q("insert into omni_messages(conversation_id,owner_uid,direction,body,status,occurred_at) values($1,$2,'incoming','Quiero ver todos los auriculares','received',now()-interval '5 minutes')",[pageCid,owner]);
let firstId=(await q("insert into omni_suggestions(owner_uid,conversation_id,version) values($1,$2,1) returning id",[owner,pageCid]))[0].id;
let first=(await q("select id,status,sources,answer from omni_suggestions where id=$1",[firstId]))[0];
assert.equal(first.status,'ready'); assert.equal(first.sources.products.length,8);
await q("update omni_suggestions set available_at=now() where id=$1",[first.id]);
assert.match(first.answer,/más/);
await q("select * from omni_auto_prepare($1)",[owner]);
assert.equal((await q("select count(*)::int n from omni_outbox where auto_suggestion_id=$1",[first.id]))[0].n,8);
await q("update omni_outbox set status='accepted' where auto_suggestion_id=$1",[first.id]);
let seen=new Set(first.sources.products.map(p=>p.id));
for(let page=2;page<=4;page++){
 await q("update omni_conversations set version=$2 where id=$1",[pageCid,page]);
 await q("insert into omni_messages(conversation_id,owner_uid,direction,body,status,occurred_at) values($1,$2,'outgoing','Opciones','sent',now()+($3::int * interval '10 seconds'))",[pageCid,owner,page]);
 await q("insert into omni_messages(conversation_id,owner_uid,direction,body,status,occurred_at) values($1,$2,'incoming','Mostrame más por favor','received',now()+($3::int * interval '10 seconds')+interval '1 second')",[pageCid,owner,page]);
 let nextId=(await q("insert into omni_suggestions(owner_uid,conversation_id,version) values($1,$2,$3) returning id",[owner,pageCid,page]))[0].id;
 let next=(await q("select id,status,sources,answer from omni_suggestions where id=$1",[nextId]))[0];
 assert.equal(next.status,'ready');
 await q("update omni_suggestions set available_at=now() where id=$1",[next.id]);
 for(let p of next.sources.products){assert(!seen.has(p.id),'repeated product');seen.add(p.id);}
 await q("select * from omni_auto_prepare($1)",[owner]);
 await q("update omni_outbox set status='accepted' where auto_suggestion_id=$1",[next.id]);
}
assert.equal(seen.size,25);
await q("select omni_agent_settings($1)",[JSON.stringify({fullStock:true,shareImages:true,multimedia:true,photoBatchSize:5,greeting:'Hola',fallback:'Contame mas',faq:[]})]);
assert.equal((await q('select agent_photo_batch_size n from omni_settings where owner_uid=$1',[owner]))[0].n,5);
await assert.rejects(q("select omni_agent_settings($1)",[JSON.stringify({fullStock:true,shareImages:true,photoBatchSize:99,greeting:'Hola',fallback:'Contame mas',faq:[]})]));


const cc='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
await q('update omni_settings set agent_photo_batch_size=8 where owner_uid=$1',[owner]);
await q("insert into omni_conversations values ($1,$2,'99999999-9999-4999-8999-999999999999','customer3','suggest',1,now())",[cc,owner]);
for(let i=1;i<=22;i++) {
 await q("insert into products(id,user_id,name,category,stock,catalog_only,sale_price,image_url) values(gen_random_uuid(),$1,$2,'Juguetes',1,false,$3,$4)",
 [owner,'Juguete '+(i<=11?'rojo':'azul')+' '+String(i).padStart(2,'0'),2000+i,'https://test.supabase.co/storage/v1/object/public/a/t'+i+'.jpg']);
}
const incoming=async(body,version)=> {
 await q("update omni_conversations set version=$2 where id=$1",[cc,version]);
 await q("insert into omni_messages(conversation_id,owner_uid,direction,body,status,occurred_at) values($1,$2,'incoming',$3,'received',now()+($4::int*interval '30 seconds'))",[cc,owner,body,version]);
 const id=(await q("insert into omni_suggestions(owner_uid,conversation_id,version) values($1,$2,$3) returning id",[owner,cc,version]))[0].id;
 await q("update omni_suggestions set created_at=now()+($2::int*interval '1 second') where id=$1",[id,version]);
 const result=(await q("select id,status,sources,answer from omni_suggestions where id=$1",[id]))[0];
 await q("update omni_suggestions set available_at=now() where id=$1",[id]);
 await q("select * from omni_auto_prepare($1)",[owner]);
 await q("update omni_outbox set status='accepted' where auto_suggestion_id=$1",[id]);
 await q("insert into omni_messages(conversation_id,owner_uid,direction,body,status,occurred_at) values($1,$2,'outgoing',$3,'sent',now()+($4::int*interval '30 seconds')+interval '1 second')",[cc,owner,result.answer??'',version]);
 return result;
};
let toys=await incoming('Quiero juguetes',1);
assert.equal(toys.sources.products.length,8);
let more=await incoming('Tenés más juguetes?',2);
assert.equal(more.sources.products.length,8);
assert(!more.sources.products.some(p=>toys.sources.products.some(x=>x.id===p.id)));
let newTopic=await incoming('Tenés más auriculares?',3);
assert.equal(newTopic.sources.products.length,8);
assert(newTopic.sources.products.every(p=>p.name.startsWith('Auricular')));
let red=await incoming('Quiero juguetes rojos',4);
assert(red.sources.products.every(p=>p.name.includes('rojo')));
let blue=await incoming('Y el azul?',5);
assert(blue.sources.products.length>0 && blue.sources.products.every(p=>p.name.includes('azul')));
let second=await incoming('Cuánto sale el segundo?',6);
assert.equal(second.sources.products.length,1);
assert.equal(second.sources.products[0].id,blue.sources.products[1].id);
let hist=(await q("select omni_agent_chat_history($1,$2) h",[owner,cc]))[0].h;
assert(hist.length>0 && hist.length<=12 && hist.some(m=>m.role==='customer') && hist.some(m=>m.role==='assistant'));
assert.deepEqual((await q("select omni_agent_chat_history($1,$2) h",['88888888-8888-4888-8888-888888888888',cc]))[0].h,[]);
await q("select omni_agent_settings($1)",[JSON.stringify({fullStock:true,shareImages:true,textModel:'qwen-1.7b',greeting:'Hola',fallback:'Contame mas',faq:[]})]);
assert.equal((await q("select agent_text_model m from omni_settings where owner_uid=$1",[owner]))[0].m,'qwen-1.7b');
await q("select omni_agent_settings($1)",[JSON.stringify({fullStock:true,shareImages:true,textModel:'codex-astra',greeting:'Hola',fallback:'Contame mas',faq:[]})]);
assert.equal((await q("select agent_text_model m from omni_settings where owner_uid=$1",[owner]))[0].m,'codex-astra');
await q("select omni_agent_settings($1)",[JSON.stringify({fullStock:true,shareImages:true,textModel:'qwen-1.7b',greeting:'Hola',fallback:'Contame mas',faq:[]})]);
await q("select omni_agent_settings($1)",[JSON.stringify({fullStock:true,shareImages:true,greeting:'Hola',fallback:'Contame mas',faq:[]})]);
assert.equal((await q("select agent_text_model m from omni_settings where owner_uid=$1",[owner]))[0].m,'qwen-1.7b');
await assert.rejects(q("select omni_agent_settings($1)",[JSON.stringify({fullStock:true,shareImages:true,textModel:'invalid',greeting:'Hola',fallback:'Contame mas',faq:[]})]));
assert.equal((await q("select omni_agent_stock_page($1,$2,$3) r",[owner,'Que garantia tienen los juguetes?',cc]))[0].r,null);
const faqs=JSON.stringify([{question:'Hacen envíos a Córdoba',answer:'Sí, hacemos envíos a Córdoba.'},{question:'Cuánto cuesta el envío',answer:'El envío cuesta $ 3000.'}]);
assert.equal((await q("select omni_agent_faq_match($1,$2) r",[faqs,'Realizan envíos a Córdoba?']))[0].r,'Sí, hacemos envíos a Córdoba.');
assert.equal((await q("select omni_agent_faq_match($1,$2) r",[faqs,'Hacen envíos a Ushuaia?']))[0].r,null);
assert.equal((await q("select omni_agent_faq_match($1,$2) r",[faqs,'Cuánto tarda el envío?']))[0].r,null);
await q("update omni_settings set auto_reply_enabled=false where owner_uid=$1",[owner]);
await q("update omni_conversations set version=7 where id=$1",[cc]);
await q("insert into omni_messages(conversation_id,owner_uid,direction,body,status,occurred_at) values($1,$2,'incoming','Y la garantía?','received',now()+interval '4 minutes')",[cc,owner]);
await q("insert into omni_suggestions(owner_uid,conversation_id,version) values($1,$2,7)",[owner,cc]);
let task=(await q("select omni_suggestion_worker('claim',$1,$2) r",[owner,worker]))[0].r;
assert.equal(task.model,'qwen-1.7b');
assert(task.history.length>0 && task.history.length<=12);

// The unified search excludes only products actually delivered, including
// when a generation selected more products than the answer displayed.
const unified=await readFile(new URL('../../../supabase/migrations/20261228210000_ai_document_source_grants.sql',import.meta.url),'utf8');
for(const [begin,end] of [
  ['CREATE FUNCTION public.ai_omni_task_state(', 'END $$;'],
  ['CREATE OR REPLACE FUNCTION public.ai_omni_stock_page(', 'END $function$;'],
]) {
  const from=unified.indexOf(begin),to=unified.indexOf(end,from);
  assert(from>=0 && to>from);
  await db.exec(unified.slice(from,to+end.length));
}
await db.exec(await readFile(new URL('../../../supabase/migrations/20261228230000_ai_unified_catalog_legacy_faq_guard.sql',import.meta.url),'utf8'));
await q('update omni_settings set agent_faq=$2::jsonb where owner_uid=$1',
  [owner,JSON.stringify([{question:'Hacen envíos',answer:'Respuesta antigua sin revisar.'}])]);
assert.equal((await q('select ai_omni_stock_page($1,$2,$3) r',[owner,'¿Hacen envíos?',cc]))[0].r,null);
assert.equal((await q('select omni_agent_preview($1) r',['Hacen envíos']))[0].r.answer,'Respuesta antigua sin revisar.');
await q("update omni_settings set agent_faq='[]'::jsonb where owner_uid=$1",[owner]);
const unifiedChat='cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const selected=['dddddddd-dddd-4ddd-8ddd-dddddddddd01','dddddddd-dddd-4ddd-8ddd-dddddddddd02'];
await q("insert into omni_conversations values ($1,$2,'99999999-9999-4999-8999-999999999999','customer4','suggest',1,now())",[unifiedChat,owner]);
for(let i=0;i<selected.length;i++) await q(
  "insert into products(id,user_id,name,category,stock,catalog_only,sale_price) values($1,$2,$3,'Audio',1,false,20000)",
  [selected[i],owner,'Auricular Prueba '+i]);
await db.exec('ALTER TABLE omni_suggestions DISABLE TRIGGER USER');
const sid=(await q("insert into omni_suggestions(owner_uid,conversation_id,version,status,sources) values($1,$2,1,'ready',$3::jsonb) returning id",
  [owner,unifiedChat,JSON.stringify({stockQuery:'Busco auriculares prueba hasta $30.000',products:selected.map((id,i)=>({id,name:'Auricular Prueba '+i}))})]))[0].id;
await db.exec('ALTER TABLE omni_suggestions ENABLE TRIGGER USER');
await q("insert into omni_outbox(owner_uid,conversation_id,request_key,body,status,auto_suggestion_id,auto_product_id) values($1,$2,$3,'Auricular Prueba 0','accepted',$3,$4)",
  [owner,unifiedChat,sid,selected[0]]);
const next=(await q('select ai_omni_stock_page($1,$2,$3) r',[owner,'¿Tenés más auriculares prueba?',unifiedChat]))[0].r;
assert(next.products.some(p=>p.id===selected[1]));
assert(!next.products.some(p=>p.id===selected[0]));

await db.exec(await readFile(new URL('../../../supabase/migrations/20261228234000_ai_catalog_typo_fallback.sql',import.meta.url),'utf8'));
const typoSearch=async question=>(await q('select ai_omni_stock_page($1,$2,NULL) r',[owner,question]))[0].r;
assert.equal((await q("select ai_catalog_one_typo('auriculra','auricular') v"))[0].v,true);
assert.equal((await q("select ai_catalog_one_typo('s20','s21') v"))[0].v,false);
const corrected=await typoSearch('Busco auriculr');
assert.deepEqual(corrected.search_correction,{from:'auriculr',to:'auricular'});
assert(corrected.products.every(p=>p.name.startsWith('Auricular')));
assert.equal(await typoSearch('Busco S2O'),null);
assert.equal(await typoSearch('¿Qué garantía tiene el auriculr?'),null);
await q("insert into products(id,user_id,name,category,stock,catalog_only,sale_price) values(gen_random_uuid(),$1,'Parlante','Audio',1,false,100), (gen_random_uuid(),$1,'Parlente','Audio',1,false,100)",[owner]);
assert.equal(await typoSearch('Busco parlunte'),null,'ambiguous corrections must not pick a product');
assert.equal((await typoSearch('Busco joystick PS3')).search_correction,undefined,'exact search stays unchanged');
const noPhoto=await typoSearch('Mostrame foto de auricular prueba');
assert.match(noPhoto.answer,/Algunas opciones no tienen foto/);
const onlyMissing=(await q('select ai_catalog_photo_notice($1,$2,$3::jsonb) r',[owner,'Foto',
  JSON.stringify({answer:'Disponible',products:[{id:'x',imageUrl:null}]})]))[0].r;
assert.match(onlyMissing.answer,/No tengo fotos disponibles/);
await q('update omni_settings set agent_share_images=false where owner_uid=$1',[owner]);
const privatePhoto=await typoSearch('Mostrame foto de joystick PS3');
assert.match(privatePhoto.answer,/No puedo compartir fotos/);
assert(privatePhoto.products.every(p=>p.imageUrl===null));
await q('update omni_settings set agent_share_images=true where owner_uid=$1',[owner]);
const availablePhoto=await typoSearch('Mostrame foto de joystick PS3 negro');
assert(availablePhoto.products.some(p=>p.imageUrl));
assert(!availablePhoto.answer.includes('No tengo fotos disponibles'));
await q("insert into products(id,user_id,name,category,stock,catalog_only,sale_price,image_url) values " +
  "('12345678-1234-4234-8234-123456789012',$1,'Auricular S20 Rosa','Audio',2,false,21900,'https://test.supabase.co/storage/v1/object/public/a/rosa.jpg')," +
  "('12345678-1234-4234-8234-123456789013',$1,'Auricular S20 Azul','Audio',2,false,25900,'https://test.supabase.co/storage/v1/object/public/a/azul.jpg')",[owner]);
const offered=await typoSearch('foto ¿Querés una foto del S20 Rosa?');
assert.deepEqual(offered.products.map(p=>p.id),['12345678-1234-4234-8234-123456789012']);
assert.match(offered.products[0].imageUrl,/rosa.jpg/);

} finally { await db.close(); }
}, 60_000);
