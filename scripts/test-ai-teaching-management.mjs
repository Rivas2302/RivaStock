import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

test('teaching management keeps revisions private, protects ownership and updates expiry', async () => {
  const db = new PGlite();
  const owner='10000000-0000-4000-8000-000000000001';
  const other='10000000-0000-4000-8000-000000000002';
  const version='20000000-0000-4000-8000-000000000001';
  const foreign='20000000-0000-4000-8000-000000000002';
  const q=async (sql,args=[]) => (await db.query(sql,args)).rows[0]?.x;
  const manage=(action,id,expected=null,content=null,oldExpiry=null,expiry=null)=>
    q('SELECT ai_teaching_management($1,$2,$3,$4,$5,$6) x',[action,id,expected,content,oldExpiry,expiry]);
  try {
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY);
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS
        $$ SELECT nullif(current_setting('test.uid',true),'')::uuid $$;
      CREATE FUNCTION omni_owner_for(text) RETURNS uuid LANGUAGE sql AS $$ SELECT auth.uid() $$;
      CREATE FUNCTION business_status(uuid) RETURNS text LANGUAGE sql AS
        $$ SELECT coalesce(nullif(current_setting('test.business_status',true),''),'active') $$;
      CREATE TABLE omni_agent_training_turns(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),owner_uid uuid NOT NULL,
        instruction text NOT NULL,proposal text,reply text,status text NOT NULL,replaces_id uuid,
        created_at timestamptz DEFAULT now(),updated_at timestamptz DEFAULT now(),UNIQUE(owner_uid,id));
      CREATE TABLE ai_teaching_versions(owner_uid uuid,teaching_id uuid,id uuid,content text,created_at timestamptz,
        PRIMARY KEY(owner_uid,id),UNIQUE(owner_uid,teaching_id,id),
        FOREIGN KEY(owner_uid,id) REFERENCES omni_agent_training_turns(owner_uid,id));
      CREATE TABLE ai_teaching_assignments(owner_uid uuid,teaching_id uuid,version_id uuid,destination text,
        PRIMARY KEY(owner_uid,teaching_id,destination),
        FOREIGN KEY(owner_uid,teaching_id,version_id) REFERENCES ai_teaching_versions(owner_uid,teaching_id,id));
      CREATE TABLE ai_teaching_expirations(owner_uid uuid,version_id uuid,expires_at timestamptz NOT NULL,
        approved_by uuid NOT NULL REFERENCES auth.users(id),approved_at timestamptz DEFAULT now(),
        PRIMARY KEY(owner_uid,version_id),FOREIGN KEY(owner_uid,version_id) REFERENCES ai_teaching_versions(owner_uid,id));
      CREATE TABLE omni_suggestions(owner_uid uuid,status text,worker_id uuid,lease_until timestamptz);
      CREATE TABLE omni_outbox(owner_uid uuid,status text,auto_suggestion_id uuid,error_code text);
      CREATE FUNCTION ai_teaching_expire(uuid) RETURNS integer LANGUAGE sql AS $$ SELECT 0 $$;
      CREATE FUNCTION omni_training_manage(text,text,uuid) RETURNS jsonb LANGUAGE sql AS $$ SELECT '[]'::jsonb $$;
      CREATE FUNCTION ai_teaching_approve_until(uuid,timestamptz) RETURNS jsonb LANGUAGE sql AS $$ SELECT '[]'::jsonb $$;
      CREATE FUNCTION omni_training_manage_before_expiration(p_action text,p_text text,p_id uuid)
        RETURNS jsonb LANGUAGE plpgsql AS $$
        DECLARE t omni_agent_training_turns%ROWTYPE;
        BEGIN
          SELECT * INTO STRICT t FROM omni_agent_training_turns WHERE id=p_id AND owner_uid=auth.uid();
          IF t.replaces_id IS NOT NULL THEN
            UPDATE omni_agent_training_turns SET status='superseded' WHERE id=t.replaces_id AND status='approved';
            IF NOT FOUND THEN RAISE EXCEPTION 'La enseñanza cambió'; END IF;
          END IF;
          UPDATE omni_agent_training_turns SET status='approved' WHERE id=p_id;
          RETURN '[]';
        END $$;
      INSERT INTO auth.users VALUES ('${owner}'),('${other}');
    `);
    const base=await readFile(new URL('../supabase/migrations/20261228210000_ai_document_source_grants.sql',import.meta.url),'utf8');
    const start=base.indexOf('CREATE FUNCTION public.ai_teaching_sync_turn()');
    const end=base.indexOf('-- Resolve only explicitly assigned',start);
    assert.ok(start>=0 && end>start);
    await db.exec(base.slice(start,end));
    await db.exec(await readFile(new URL('../supabase/migrations/20270101221728_ai_teaching_management.sql',import.meta.url),'utf8'));
    await db.exec(`SET test.uid='${owner}';
      INSERT INTO omni_agent_training_turns(id,owner_uid,instruction,proposal,status) VALUES
      ('${version}','${owner}','Original','Ofrecer retiro','approved'),
      ('${foreign}','${other}','Privada','Regla privada','approved');
      INSERT INTO omni_suggestions VALUES ('${owner}','ready',NULL,NULL);
      INSERT INTO omni_outbox VALUES ('${owner}','pending',gen_random_uuid(),NULL);
    `);
    await assert.rejects(manage('draft',foreign,'Regla privada','Cambio privado'),/vigente/);
    await db.exec("SET test.business_status='suspended'");
    await assert.rejects(manage('draft',version,'Ofrecer retiro','Cambio'),/suspendida/);
    await db.exec("SET test.business_status='active'");
    await assert.rejects(manage('draft',version,'Texto viejo','Cambio nuevo'),/cambió/);
    await assert.rejects(manage('expiry',version,null,null,null,'2000-01-01T00:00:00Z'),/futuro/);
    const deadline='2099-01-01T12:00:00.000Z';
    await manage('expiry',version,null,null,null,deadline);
    assert.equal(await q("SELECT status x FROM omni_suggestions WHERE owner_uid=$1",[owner]),'invalid');
    assert.equal(await q("SELECT status x FROM omni_outbox WHERE owner_uid=$1",[owner]),'cancelled');
    await assert.rejects(manage('expiry',version,null,null,null,null),/cambió/);
    const draft=await manage('draft',version,'Ofrecer retiro','Ofrecer retiro en el local');
    assert.equal(await q('SELECT status x FROM omni_agent_training_turns WHERE id=$1',[version]),'approved');
    await assert.rejects(manage('draft',version,'Ofrecer retiro','Otra corrección'),/pendiente/);
    await q("SELECT omni_training_manage_before_expiration('approve',NULL,$1) x",[draft.id]);
    assert.equal(await q('SELECT status x FROM omni_agent_training_turns WHERE id=$1',[version]),'superseded');
    assert.equal(await q('SELECT expires_at=$2::timestamptz x FROM ai_teaching_expirations WHERE version_id=$1',[draft.id,deadline]),true);
    await manage('expiry',draft.id,null,null,deadline,null);
    assert.equal(await q('SELECT count(*)::int x FROM ai_teaching_expirations WHERE version_id=$1',[draft.id]),0);
    await manage('expiry',draft.id,null,null,null,deadline);
    const next=await manage('draft',draft.id,'Ofrecer retiro en el local','Informar horarios de retiro');
    const revised='2099-02-01T12:00:00.000Z';
    await q('SELECT ai_teaching_approve_until($1,$2) x',[next.id,revised]);
    assert.equal(await q('SELECT expires_at=$2::timestamptz x FROM ai_teaching_expirations WHERE version_id=$1',[next.id,revised]),true);
    assert.equal(await q('SELECT status x FROM omni_agent_training_turns WHERE id=$1',[next.id]),'approved');
    assert.equal(await q("SELECT has_function_privilege('anon','ai_teaching_management(text,uuid,text,text,timestamptz,timestamptz)','EXECUTE') x"),false);
    await db.exec("SET test.uid=''");
    await assert.rejects(manage('draft',draft.id,'Ofrecer retiro en el local','Cambio'),/permiso/);
  } finally { await db.close(); }
});
