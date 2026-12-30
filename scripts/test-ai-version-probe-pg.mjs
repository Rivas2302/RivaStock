import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { versionProbeSql } from './ai-version-migration-plan.mjs';

// Validate the probe itself against PostgreSQL with a minimal synthetic
// schema. The full Supabase migration rehearsal is a separate control.
test('version probe detects data loss and tenant leaks in PostgreSQL',async()=>{
  const db=new PGlite(),ids=Array.from({length:4},()=>randomUUID());
  try {
    await db.exec(`CREATE ROLE authenticated;
      CREATE SCHEMA auth;
      CREATE TABLE auth.users(id uuid PRIMARY KEY,email text,raw_user_meta_data jsonb);
      CREATE TABLE public.business_subscriptions(owner_uid uuid PRIMARY KEY,plan_code text,status text);
      CREATE TABLE public.products(id uuid PRIMARY KEY,user_id uuid,name text,sale_price numeric,stock integer);
      ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
      GRANT SELECT ON public.products TO authenticated;
      CREATE POLICY tenant ON public.products FOR SELECT TO authenticated
        USING (user_id::text=current_setting('request.jwt.claim.sub',true));`);
    await db.exec(versionProbeSql(...ids,'seed'));
    await db.exec(versionProbeSql(...ids,'check'));
    await db.exec('UPDATE public.products SET stock=0');
    await assert.rejects(db.exec(versionProbeSql(...ids,'check')),/upgrade_legacy_read/);
    await db.exec('ROLLBACK');
    await db.exec('UPDATE public.products SET stock=3 WHERE id=\''+ids[2]+'\'; UPDATE public.products SET stock=2 WHERE id=\''+ids[3]+'\'; ALTER TABLE public.products DISABLE ROW LEVEL SECURITY');
    await assert.rejects(db.exec(versionProbeSql(...ids,'check')),/upgrade_legacy_read/);
  } finally {await db.close();}
});
