import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

test('approved teaching expiration removes effective rules and invalidates pending work', async () => {
  const db = new PGlite();
  const owner = '10000000-0000-4000-8000-000000000001', other = '10000000-0000-4000-8000-000000000002';
  const version = '20000000-0000-4000-8000-000000000001', otherVersion = '20000000-0000-4000-8000-000000000002';
  const worker = '30000000-0000-4000-8000-000000000001', suggestion = '40000000-0000-4000-8000-000000000001';
  const outbox = '50000000-0000-4000-8000-000000000001';
  const q = async (sql, args = []) => (await db.query(sql, args)).rows[0]?.x;
  const migration = await readFile(new URL('../supabase/migrations/20261228210000_ai_document_source_grants.sql', import.meta.url), 'utf8');
  const section = (start, end) => {
    const a = migration.indexOf(start), b = migration.indexOf(end, a);
    assert.ok(a >= 0 && b > a);
    return migration.slice(a, b);
  };
  try {
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY);
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.uid',true),'')::uuid $$;
      CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.role',true),'') $$;
      CREATE FUNCTION business_status(uuid) RETURNS text LANGUAGE sql STABLE AS $$ SELECT coalesce(nullif(current_setting('test.business_status',true),''),'active') $$;
      CREATE FUNCTION omni_owner_for(text) RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT auth.uid() $$;
      CREATE FUNCTION prevent_suspended_business_writes() RETURNS trigger LANGUAGE plpgsql AS
        $$ BEGIN
          IF auth.role()='authenticated' AND business_status(coalesce(NEW.owner_uid,OLD.owner_uid))='suspended'
            THEN RAISE EXCEPTION 'Cuenta suspendida'; END IF;
          IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW;
        END $$;
      CREATE TABLE omni_agent_training_turns(owner_uid uuid,id uuid,proposal text,status text,replaces_id uuid,
        created_at timestamptz DEFAULT now(),updated_at timestamptz DEFAULT now(),PRIMARY KEY(owner_uid,id));
      CREATE TRIGGER suspension_write_guard BEFORE INSERT OR UPDATE OR DELETE ON omni_agent_training_turns
        FOR EACH ROW EXECUTE FUNCTION prevent_suspended_business_writes();
      CREATE TABLE ai_teaching_versions(owner_uid uuid,teaching_id uuid,id uuid,content text,created_at timestamptz,
        PRIMARY KEY(owner_uid,id),UNIQUE(owner_uid,teaching_id,id));
      CREATE TABLE ai_teaching_assignments(owner_uid uuid,teaching_id uuid,version_id uuid,destination text,
        PRIMARY KEY(owner_uid,teaching_id,destination),
        FOREIGN KEY(owner_uid,teaching_id,version_id) REFERENCES ai_teaching_versions(owner_uid,teaching_id,id));
      CREATE TABLE omni_suggestions(id uuid PRIMARY KEY,owner_uid uuid,status text,worker_id uuid,lease_until timestamptz,sources jsonb);
      CREATE TABLE omni_outbox(id uuid PRIMARY KEY,owner_uid uuid,auto_suggestion_id uuid,status text,error_code text);
      CREATE TABLE ai_bridge_devices(id uuid PRIMARY KEY,user_id uuid,revoked_at timestamptz);
      CREATE FUNCTION ai_teaching_rules(uuid,text) RETURNS jsonb LANGUAGE sql AS $$ SELECT '[]'::jsonb $$;
      CREATE FUNCTION omni_training_manage(p_action text,p_text text DEFAULT NULL,p_id uuid DEFAULT NULL) RETURNS jsonb
      LANGUAGE plpgsql AS $$ DECLARE own uuid:=auth.uid(); BEGIN
        IF p_action='approve' THEN UPDATE omni_agent_training_turns SET status='approved' WHERE owner_uid=own AND id=p_id; END IF;
        RETURN coalesce((SELECT jsonb_agg(to_jsonb(t)) FROM omni_agent_training_turns t WHERE owner_uid=own),'[]');
      END $$;
      CREATE FUNCTION ai_teaching_assignment_manage(text,uuid,text,uuid) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{}'::jsonb $$;
      CREATE FUNCTION ai_teaching_simulation_manage(text,uuid,uuid,jsonb) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{}'::jsonb $$;
      CREATE FUNCTION ai_teaching_regression_manage(text,uuid,uuid,text) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{}'::jsonb $$;
      CREATE FUNCTION ai_change_manage(text,uuid,text,jsonb,jsonb,text) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{}'::jsonb $$;
      CREATE FUNCTION ai_teaching_simulation_worker(text,uuid,uuid,uuid,jsonb) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{}'::jsonb $$;
      CREATE FUNCTION omni_suggestion_context_v2(uuid,uuid,uuid,jsonb) RETURNS jsonb LANGUAGE sql AS $$ SELECT ai_teaching_rules($1,'atencion') $$;
      CREATE FUNCTION omni_outbox_claim(uuid,uuid) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{"claimed":true}'::jsonb $$;
      INSERT INTO auth.users VALUES ('${owner}'),('${other}');
      INSERT INTO ai_bridge_devices VALUES ('${worker}','${owner}',NULL);
    `);
    await db.exec(section('CREATE FUNCTION public.ai_teaching_sync_turn()', '-- Resolve only explicitly assigned'));
    await db.exec(section('CREATE FUNCTION public.ai_teaching_invalidate_assignment()', 'CREATE FUNCTION public.ai_teaching_assignment_manage('));
    await db.exec(section('CREATE FUNCTION public.ai_training_invalidate_work()', 'CREATE FUNCTION public.ai_training_proposal_edit('));
    await db.exec(await readFile(new URL('../supabase/migrations/20261228233000_ai_teaching_expiration.sql', import.meta.url), 'utf8'));
    await db.exec(`
      INSERT INTO omni_agent_training_turns(owner_uid,id,proposal,status) VALUES
        ('${owner}','${version}','Ofrecer retiro','proposed'),('${other}','${otherVersion}','Regla privada','proposed');
      SET test.uid='${owner}';
    `);
    const approve = (id, expires) => q('SELECT ai_teaching_approve_until($1,$2) x', [id, expires]);
    await assert.rejects(approve(version, '2000-01-01T00:00:00Z'), /futuro/);
    await assert.rejects(approve(otherVersion, '2099-01-01T00:00:00Z'), /inválida/);
    await approve(version, '2099-01-01T00:00:00Z');
    await approve(version, '2099-01-01T00:00:00Z');
    await assert.rejects(approve(version, '2099-02-01T00:00:00Z'), /ya fue aprobada/);
    assert.deepEqual(await q("SELECT ai_teaching_rules($1,'atencion') x", [owner]), ['Ofrecer retiro']);
    await db.exec(`
      INSERT INTO omni_suggestions VALUES ('${suggestion}','${owner}','ready',NULL,NULL,
        '{"teaching_versions":[{"version_id":"${version}"}]}');
      INSERT INTO omni_outbox VALUES ('${outbox}','${owner}','${suggestion}','pending',NULL);
    `);
    await db.query("UPDATE ai_teaching_expirations SET expires_at=now()-interval '1 second' WHERE owner_uid=$1", [owner]);
    // Reading effective rules fails closed even before cleanup runs.
    assert.deepEqual(await q("SELECT ai_teaching_rules($1,'atencion') x", [owner]), []);
    await db.query("UPDATE omni_suggestions SET status='processing' WHERE id=$1", [suggestion]);
    await assert.rejects(db.query("UPDATE omni_suggestions SET status='ready' WHERE id=$1", [suggestion]), /ya venció/);
    await q('SELECT omni_outbox_claim($1,$2) x', [owner, outbox]);
    assert.equal(await q('SELECT status x FROM omni_outbox WHERE id=$1', [outbox]), 'cancelled');
    assert.equal(await q('SELECT status x FROM omni_agent_training_turns WHERE owner_uid=$1 AND id=$2', [owner, version]), 'superseded');
    assert.equal(await q('SELECT count(*)::int x FROM ai_teaching_assignments WHERE owner_uid=$1', [owner]), 0);
    assert.equal(await q('SELECT ai_teaching_expire_due() x'), 0);
    await db.exec(`SET test.uid='${other}';`);
    await approve(otherVersion, '2099-01-01T00:00:00Z');
    assert.deepEqual(await q("SELECT ai_teaching_rules($1,'atencion') x", [other]), ['Regla privada']);
    await assert.rejects(q('SELECT omni_suggestion_context_v2($1,$2,NULL,\'{}\') x', [other, worker]), /Worker inválido/);
    await db.query("UPDATE ai_teaching_expirations SET expires_at=now()-interval '1 second' WHERE owner_uid=$1", [other]);
    await db.exec("SET test.role='authenticated'; SET test.business_status='suspended';");
    const listed = await q("SELECT omni_training_manage('list',NULL,NULL) x");
    assert.equal(listed[0].status, 'superseded');
    assert.deepEqual(await q("SELECT ai_teaching_rules($1,'atencion') x", [other]), []);
    assert.equal(await q('SELECT status x FROM omni_agent_training_turns WHERE owner_uid=$1 AND id=$2', [other, otherVersion]), 'approved');
    await assert.rejects(db.query("UPDATE omni_agent_training_turns SET status='proposed' WHERE owner_uid=$1", [other]), /suspendida/);
    await db.exec("SET test.role='service_role';");
    assert.equal(await q('SELECT ai_teaching_expire_due() x'), 1);
    assert.equal(await q('SELECT status x FROM omni_agent_training_turns WHERE owner_uid=$1 AND id=$2', [other, otherVersion]), 'superseded');
    assert.equal(await q('SELECT ai_teaching_expire_due() x'), 0);
  } finally { await db.close(); }
});
