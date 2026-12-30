import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { compareMigrationTrees, versionMigrationPlan, versionProbeSql, BASELINE } from './ai-version-migration-plan.mjs';

test('pinned baseline is preserved and additions are ordered',()=>{
  const root=fileURLToPath(new URL('..',import.meta.url));
  const plan=versionMigrationPlan(root);
  assert.equal(plan.baseline,BASELINE);
  assert.ok(plan.baseline_files.length>0&&plan.added_files.length>0);
  assert.ok(plan.added_files[0]>plan.baseline_files.at(-1));
  assert.match(plan.sha256,/^[a-f0-9]{64}$/);
});
test('changed, missing and backdated migrations block an upgrade rehearsal',()=>{
  const base=new Map([['0001_a.sql','a'],['0003_c.sql','c']]);
  assert.throws(()=>compareMigrationTrees(base,new Map([['0001_a.sql','a']])),/removed/);
  assert.throws(()=>compareMigrationTrees(base,new Map([['0001_a.sql','b'],['0003_c.sql','c']])),/changed/);
  assert.throws(()=>compareMigrationTrees(base,new Map([...base,['0002_b.sql','b']])),/out_of_order/);
});
test('probe SQL only accepts UUIDs and checks both tenants without modifying them',()=>{
  const ids=['1','2','3','4'].map(n=>n.repeat(8)+'-0000-4000-8000-000000000001');
  assert.throws(()=>versionProbeSql(...ids.slice(0,3),"' OR true",'seed'),/invalid_probe_id/);
  const check=versionProbeSql(...ids,'check');
  assert.match(check,/SET LOCAL ROLE authenticated/);assert.match(check,/ROLLBACK/);
  for(const id of ids) assert.ok(check.includes(id));
  assert.throws(()=>versionProbeSql(...ids,'unknown'),/invalid_probe_phase/);
});
