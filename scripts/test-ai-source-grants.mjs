import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

const owner = '10000000-0000-4000-8000-000000000001';
const other = '10000000-0000-4000-8000-000000000002';
const doc = '20000000-0000-4000-8000-000000000001';
const version = '30000000-0000-4000-8000-000000000001';

test('version grants enforce ownership, permissions and invalidation in PostgreSQL', async () => {
  const db = new PGlite();
  const query = async (sql, params = []) => (await db.query(sql, params)).rows;
  try {
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE FUNCTION public.prevent_suspended_business_writes() RETURNS trigger LANGUAGE plpgsql AS
        $$ BEGIN IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW; END $$;
      CREATE SCHEMA auth;
      CREATE TABLE auth.users(id uuid PRIMARY KEY);
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
        $$ SELECT nullif(current_setting('test.uid',true),'')::uuid $$;
      GRANT USAGE ON SCHEMA auth TO authenticated;
      CREATE FUNCTION public.knowledge_owner_for(action text) RETURNS uuid
        LANGUAGE sql STABLE AS $$ SELECT CASE WHEN action='write' AND current_setting('test.readonly',true)='yes'
          THEN NULL ELSE auth.uid() END $$;
      CREATE FUNCTION public.omni_owner_for(action text) RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT auth.uid() $$;
      CREATE TABLE knowledge_documents(user_id uuid,id uuid,status text,rag_enabled boolean,index_status text,
        published_version_id uuid,indexed_version_id uuid,PRIMARY KEY(user_id,id));
      CREATE TABLE knowledge_document_versions(user_id uuid,document_id uuid,id uuid,PRIMARY KEY(user_id,id));
      CREATE TABLE omni_agent_training_turns(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),owner_uid uuid,
        instruction text,reply text,proposal text,status text,replaces_id uuid,worker_id uuid,
        lease_until timestamptz,created_at timestamptz DEFAULT now(),updated_at timestamptz DEFAULT now());
      CREATE TABLE omni_suggestions(owner_uid uuid,status text,worker_id uuid,lease_until timestamptz);
      CREATE TABLE omni_outbox(owner_uid uuid,status text,error_code text,auto_suggestion_id uuid);
      CREATE TABLE omni_settings(owner_uid uuid);
      INSERT INTO auth.users VALUES ('${owner}'),('${other}');
      INSERT INTO knowledge_documents VALUES ('${owner}','${doc}','published',true,'ready','${version}','${version}');
      INSERT INTO knowledge_document_versions VALUES ('${owner}','${doc}','${version}');
    `);
    const migration = await readFile(new URL('../supabase/migrations/20261228210000_ai_document_source_grants.sql', import.meta.url), 'utf8');
    const split = migration.indexOf('-- Roll out the new attention path');
    assert.ok(split > 0);
    await db.exec(migration.slice(0, split) + 'COMMIT;');
    await db.exec(`SET ROLE authenticated; SET test.uid='${owner}';`);
    const manage = (action, ver = version, destination = 'atencion') =>
      query('SELECT ai_document_source_manage($1,$2,$3,$4) AS result', [action, doc, ver, destination]);
    assert.deepEqual((await manage('list'))[0].result, []);
    assert.equal((await manage('grant'))[0].result[0].destination, 'atencion');
    assert.equal((await manage('grant'))[0].result.length, 1);
    await assert.rejects(query('SELECT * FROM ai_document_source_grants'), /permission denied/);
    await db.exec(`SET test.uid='${other}';`);
    await assert.rejects(manage('grant'), /Documento inválido/);
    await db.exec(`SET test.uid='${owner}'; SET test.readonly='yes';`);
    await assert.rejects(manage('revoke'), /Sin permiso/);
    await db.exec("SET test.readonly='no';");
    await assert.rejects(manage('grant', '30000000-0000-4000-8000-000000000002'), /publicada e indexada/);
    await db.exec(`RESET ROLE; INSERT INTO omni_suggestions VALUES ('${owner}','ready',NULL,NULL),('${other}','ready',NULL,NULL);
      INSERT INTO omni_outbox VALUES ('${owner}','pending',NULL,gen_random_uuid()); SET ROLE authenticated;`);
    assert.deepEqual((await manage('revoke'))[0].result, []);
    await db.exec('RESET ROLE');
    assert.deepEqual((await query('SELECT status FROM omni_suggestions ORDER BY owner_uid')).map(x => x.status), ['invalid','ready']);
    assert.equal((await query('SELECT status FROM omni_outbox'))[0].status, 'cancelled');
    await db.exec(`SET ROLE authenticated;`);
    await manage('grant');
    await db.exec(`RESET ROLE; UPDATE knowledge_documents SET published_version_id=NULL WHERE id='${doc}';`);
    assert.equal((await query('SELECT count(*)::int AS n FROM ai_document_source_grants'))[0].n, 0);
  } finally { await db.close(); }
});

test('the actual suggestion retrieval excludes catalog-only and other-business documents', async () => {
  const { vector } = await import('@electric-sql/pglite-pgvector');
  const db = new PGlite({ extensions: { vector } });
  try {
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE FUNCTION public.prevent_suspended_business_writes() RETURNS trigger LANGUAGE plpgsql AS
        $$ BEGIN IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW; END $$;
      CREATE SCHEMA auth; CREATE SCHEMA extensions;
      CREATE EXTENSION vector WITH SCHEMA extensions;
      CREATE TABLE auth.users(id uuid PRIMARY KEY);
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
        $$ SELECT nullif(current_setting('test.uid',true),'')::uuid $$;
      CREATE FUNCTION knowledge_owner_for(action text) RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT auth.uid() $$;
      CREATE FUNCTION omni_owner_for(action text) RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT auth.uid() $$;
      CREATE FUNCTION business_require_active(uuid) RETURNS void LANGUAGE plpgsql STABLE AS $$ BEGIN RETURN; END $$;
      CREATE FUNCTION kb_unaccent(text) RETURNS text LANGUAGE sql IMMUTABLE AS $$ SELECT $1 $$;
      CREATE TABLE knowledge_documents(user_id uuid,id uuid,status text,rag_enabled boolean,index_status text,
        published_version_id uuid,indexed_version_id uuid,indexed_job_id uuid,category_id uuid,folder_id uuid,title text,
        PRIMARY KEY(user_id,id));
      CREATE TABLE knowledge_document_versions(user_id uuid,document_id uuid,id uuid,version_number int,PRIMARY KEY(user_id,id));
      CREATE TABLE knowledge_chunks(id uuid,user_id uuid,document_id uuid,version_id uuid,job_id uuid,
        section_path text,page_from int,page_to int,content text,embedding extensions.vector(384),
        search_tsv tsvector,embedding_model text);
      CREATE TABLE knowledge_document_tags(document_id uuid,tag_id uuid);
      CREATE TABLE omni_suggestions(id uuid,owner_uid uuid,worker_id uuid,lease_until timestamptz,status text,
        conversation_id uuid,version bigint,sources jsonb,created_at timestamptz DEFAULT now());
      CREATE TABLE omni_conversations(id uuid,owner_uid uuid,control text,version bigint);
      CREATE TABLE ai_bridge_devices(id uuid,user_id uuid,revoked_at timestamptz);
      CREATE TABLE omni_settings(owner_uid uuid,suggestions_enabled boolean,agent_full_stock boolean,auto_reply_enabled boolean DEFAULT false);
      CREATE FUNCTION omni_agent_stock_context(uuid,text) RETURNS jsonb LANGUAGE sql AS $$ SELECT '[]'::jsonb $$;
      CREATE TABLE omni_outbox(owner_uid uuid,status text,error_code text,auto_suggestion_id uuid,request_key uuid,
        conversation_id uuid,auto_product_id uuid,body text,created_at timestamptz DEFAULT now());
      CREATE TABLE products(user_id uuid,id uuid,category text,description text,stock integer,catalog_only boolean,sale_price numeric);
      CREATE FUNCTION omni_agent_normalize(text) RETURNS text LANGUAGE sql IMMUTABLE AS $$ SELECT lower($1) $$;
      CREATE FUNCTION omni_agent_stock_page(uuid,text,uuid) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{"products":[]}'::jsonb $$;
      CREATE TABLE omni_agent_training_turns(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),owner_uid uuid,instruction text,reply text,proposal text,
        status text,replaces_id uuid,worker_id uuid,lease_until timestamptz,created_at timestamptz DEFAULT now(),updated_at timestamptz DEFAULT now());
    `);
    const rag = await readFile(new URL('../supabase/migrations/20261025184450_knowledge_rag.sql', import.meta.url), 'utf8');
    const start = rag.indexOf('CREATE OR REPLACE FUNCTION public.knowledge_match_chunks(');
    const end = rag.indexOf('-- Keyword-only chunk search', start);
    await db.exec(rag.slice(start,end));
    const migration = await readFile(new URL('../supabase/migrations/20261228210000_ai_document_source_grants.sql', import.meta.url), 'utf8');
    await db.exec(migration);
    await db.exec(`CREATE OR REPLACE FUNCTION ai_omni_stock_page(p_owner uuid,p_question text,p_conversation uuid) RETURNS jsonb LANGUAGE sql AS
      $$ SELECT '{"products":[]}'::jsonb $$;`);
    const worker = '40000000-0000-4000-8000-000000000001';
    const suggestion = '50000000-0000-4000-8000-000000000001';
    const conversation = '60000000-0000-4000-8000-000000000001';
    const job = '70000000-0000-4000-8000-000000000001';
    await db.exec(`
      INSERT INTO auth.users VALUES ('${owner}'),('${other}');
      INSERT INTO knowledge_documents VALUES ('${owner}','${doc}','published',true,'ready','${version}','${version}','${job}',NULL,NULL,'Auriculares');
      INSERT INTO knowledge_document_versions VALUES ('${owner}','${doc}','${version}',1);
      INSERT INTO knowledge_chunks VALUES (gen_random_uuid(),'${owner}','${doc}','${version}','${job}','Guía',1,1,
        'Auriculares disponibles',array_fill(0::real,ARRAY[384])::extensions.vector,
        to_tsvector('spanish','Auriculares disponibles'),'test');
      INSERT INTO ai_bridge_devices VALUES ('${worker}','${owner}',NULL);
      INSERT INTO omni_settings(owner_uid,suggestions_enabled,agent_full_stock) VALUES ('${owner}',true,true);
      INSERT INTO omni_conversations VALUES ('${conversation}','${owner}','suggest',1);
      SET test.uid='${owner}';
      SELECT ai_unified_attention_manage(true);
      INSERT INTO omni_suggestions(id,owner_uid,worker_id,lease_until,status,conversation_id,version,sources)
        VALUES ('${suggestion}','${owner}','${worker}',now()+interval '1 hour','processing','${conversation}',1,'{}');
    `);
    const context = async () => (await db.query(
      'SELECT omni_suggestion_context_v2($1,$2,$3,$4::jsonb) AS data',
      [owner,worker,suggestion,JSON.stringify({question:'Auriculares',unified_protocol:1})]
    )).rows[0].data;
    await assert.rejects(db.query('SELECT omni_suggestion_context_v2($1,$2,$3,$4::jsonb)',
      [owner,worker,suggestion,JSON.stringify({question:'Auriculares'})]), /Bridge incompatible/);
    await db.query('SELECT ai_document_source_manage($1,$2,$3,$4)', ['grant',doc,version,'catalogo']);
    assert.deepEqual((await context()).sources, []);
    await db.query('SELECT ai_document_source_manage($1,$2,$3,$4)', ['grant',doc,version,'atencion']);
    const sources = (await context()).sources;
    assert.equal(sources.length, 1);
    assert.equal(sources[0].version_id, version);
    const cheap='90000000-0000-4000-8000-000000000001', expensive='90000000-0000-4000-8000-000000000002';
    await db.exec(`INSERT INTO products VALUES
      ('${owner}','${cheap}','auriculares','Azul',1,false,25000),
      ('${owner}','${expensive}','auriculares','Rojo',1,false,40000);
      CREATE OR REPLACE FUNCTION ai_omni_stock_page(p_owner uuid,p_question text,p_conversation uuid) RETURNS jsonb LANGUAGE sql AS
      $$ SELECT '{"stockQuery":"Busco auriculares hasta $30.000","products":[{"id":"${cheap}","price":25000},{"id":"${expensive}","price":40000}]}'::jsonb $$;`);
    const budgetContext=(await db.query('SELECT omni_suggestion_context_v2($1,$2,$3,$4::jsonb) AS data',
      [owner,worker,suggestion,JSON.stringify({question:'Auriculares',original_question:'Busco auriculares hasta $30.000',unified_protocol:1})])).rows[0].data;
    assert.deepEqual(budgetContext.products.map(p=>p.id),[cheap]);
    const delivered='90000000-0000-4000-8000-000000000003';
    await db.query(`INSERT INTO omni_suggestions(id,owner_uid,conversation_id,sources)
      VALUES ($1,$2,$3,$4::jsonb)`,[delivered,owner,conversation,JSON.stringify({
        stockQuery:'Busco auriculares hasta $30.000',products:[{id:cheap,name:'Auricular Azul'},{id:expensive,name:'Auricular Rojo'}],
      })]);
    await db.query(`INSERT INTO omni_outbox(owner_uid,status,auto_suggestion_id,request_key,conversation_id,auto_product_id,body)
      VALUES ($1,'accepted',$2,$2,$3,$4,'Auricular Azul')`,[owner,delivered,conversation,cheap]);
    const state=(await db.query('SELECT ai_omni_task_state($1,$2) AS data',[owner,conversation])).rows[0].data;
    assert.deepEqual(state.last_delivered_ids,[cheap]);
    assert.deepEqual(state.delivered_ids,[cheap]);
    assert.equal(state.budget_text,'30.000');
    assert.equal((await db.query('SELECT ai_omni_task_state($1,$2) AS data',[other,conversation])).rows[0].data,null);
    await db.query('SELECT ai_document_source_manage($1,$2,$3,$4)', ['revoke',doc,version,'atencion']);
    assert.equal(await context(), null);
    const oldRule = '80000000-0000-4000-8000-000000000001';
    const newRule = '80000000-0000-4000-8000-000000000002';
    await db.exec(`INSERT INTO omni_agent_training_turns(id,owner_uid,instruction,proposal,status,replaces_id) VALUES
      ('${oldRule}','${owner}','Original','Regla original','superseded',NULL),
      ('${newRule}','${owner}','Cambio','Regla nueva','approved','${oldRule}');`);
    const manage = async (action, id) => (await db.query(
      'SELECT omni_training_manage($1,NULL,$2) AS turns', [action,id])).rows[0].turns;
    const restored = (await manage('restore', oldRule)).find(t => t.status === 'proposed');
    assert.equal(restored.proposal, 'Regla original');
    assert.equal(restored.replaces_id, newRule);
    assert.equal((await manage('restore', oldRule)).filter(t => t.status === 'proposed').length, 1);
    await db.query('SELECT ai_training_proposal_edit($1,$2,$3)', [restored.id, 'Regla original', 'Regla corregida']);
    await assert.rejects(db.query('SELECT ai_training_proposal_edit($1,$2,$3)',
      [restored.id, 'Regla original', 'Cambio tardío']), /propuesta cambió/);
    const approved = await manage('approve', restored.id);
    assert.equal(approved.find(t => t.id === newRule).status, 'superseded');
    assert.equal(approved.find(t => t.id === restored.id).status, 'approved');
    assert.equal((await manage('approve', restored.id)).filter(t => t.status === 'approved').length, 1);
    await db.query('SELECT ai_teaching_assignment_manage($1,$2,$3,NULL)', ['grant',restored.id,'marketing']);
    await db.query('SELECT ai_teaching_assignment_manage($1,$2,$3,NULL)', ['grant',restored.id,'atencion']);
    await db.query('SELECT ai_teaching_assignment_manage($1,$2,$3,$4)', ['revoke',restored.id,'atencion',restored.id]);
    const rules = async destination => (await db.query('SELECT ai_teaching_rules($1,$2) AS rules', [owner,destination])).rows[0].rules;
    assert.deepEqual(await rules('marketing'), ['Regla corregida']);
    assert.deepEqual(await rules('ventas'), []);
    const next = '80000000-0000-4000-8000-000000000003';
    await db.query(`INSERT INTO omni_agent_training_turns(id,owner_uid,instruction,proposal,status,replaces_id)
      VALUES ($1,$2,'Cambio','Nueva revisión','proposed',$3)`, [next,owner,restored.id]);
    await manage('approve',next);
    assert.deepEqual(await rules('marketing'), ['Nueva revisión']);
    assert.deepEqual(await rules('atencion'), []);
    await assert.rejects(db.query('SELECT ai_teaching_assignment_manage($1,$2,$3,$4)',
      ['revoke',next,'marketing',restored.id]), /asignación cambió/);
    await db.query('SELECT ai_teaching_assignment_manage($1,$2,$3,$4)', ['revoke',next,'marketing',next]);
    assert.deepEqual(await rules('marketing'), []);
    assert.equal((await db.query('SELECT ai_unified_attention_manage(false) AS mode')).rows[0].mode,'paused');
    assert.equal((await db.query('SELECT suggestions_enabled FROM omni_settings WHERE owner_uid=$1',[owner])).rows[0].suggestions_enabled,false);
    assert.equal(await context(),null);
    const draft=async(text=null,revision=null)=>(await db.query(
      'SELECT ai_training_draft_manage(NULL,$1,NULL,$2) AS data',[text,revision])).rows[0].data;
    assert.equal((await draft()).revision,0);
    assert.equal((await draft('Borrador',0)).revision,1);
    await assert.rejects(draft('Cambio tardío',0),/otro dispositivo/);
    assert.equal((await draft()).text,'Borrador');
  } finally { await db.close(); }
});
