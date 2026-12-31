import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// Source baseline on main at the time of review. This does not assert that
// production is running this revision.
export const BASELINE='9642728167cfaec08c5e5de7cf86a21d39dd6b6f';
const prefix='supabase/migrations/';
function migrationTree(root,ref) {
  const output=execFileSync('git',['-C',root,'ls-tree','-r','-z',ref,'--',prefix],
    {encoding:'utf8',windowsHide:true,maxBuffer:16*1024*1024});
  const entries=new Map();
  for(const entry of output.split('\0').filter(Boolean)) {
    const match=entry.match(/^100644 blob ([a-f0-9]{40})\t(.+)$/);
    if(!match||!match[2].startsWith(prefix)) throw new Error('invalid_migration_tree');
    const name=match[2].slice(prefix.length);
    if(!/^\d+_[a-zA-Z0-9_]+\.sql$/.test(name)||entries.has(name)) throw new Error('invalid_migration_name');
    entries.set(name,match[1]);
  }
  return entries;
}
export function compareMigrationTrees(base,candidate) {
  if(!base.size||!candidate.size) throw new Error('migration_tree_empty');
  for(const [name,sha] of base) {
    if(!candidate.has(name)) throw new Error('baseline_migration_removed');
    if(candidate.get(name)!==sha) throw new Error('baseline_migration_changed');
  }
  const previous=[...base.keys()].sort(),added=[...candidate.keys()].filter(k=>!base.has(k)).sort();
  if(added.some(name=>name<=previous.at(-1))) throw new Error('migration_out_of_order');
  const digest=createHash('sha256').update([...candidate].sort().map(([n,s])=>n+' '+s).join('\n')).digest('hex');
  return {baseline_files:previous,added_files:added,sha256:digest};
}
export function versionMigrationPlan(root) {
  // A shallow checkout without the pinned baseline must stop here.
  return {baseline:BASELINE,...compareMigrationTrees(migrationTree(root,BASELINE),migrationTree(root,'HEAD'))};
}
export function versionProbeSql(ownerA,ownerB,productA,productB,phase) {
  const ids=[ownerA,ownerB,productA,productB];
  if(ids.some(id=>!(/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i).test(id)))
    throw new Error('invalid_probe_id');
  if(phase==='seed') return `BEGIN;
SELECT set_config('request.jwt.claim.sub','${ownerA}',true);
SELECT set_config('request.jwt.claim.role','authenticated',true);
INSERT INTO auth.users(id,email,raw_user_meta_data) VALUES
 ('${ownerA}','upgrade-a-${ownerA}@example.invalid',jsonb_build_object('business_name','Upgrade A ${ownerA}')),
 ('${ownerB}','upgrade-b-${ownerB}@example.invalid',jsonb_build_object('business_name','Upgrade B ${ownerB}'));
INSERT INTO public.business_subscriptions(owner_uid,plan_code,status)
 VALUES ('${ownerA}','pro','active'),('${ownerB}','pro','active')
 ON CONFLICT(owner_uid) DO UPDATE SET plan_code='pro',status='active';
INSERT INTO public.products(id,user_id,name,sale_price,stock)
 VALUES ('${productA}','${ownerA}','Producto previo A',21900,3);
SELECT set_config('request.jwt.claim.sub','${ownerB}',true);
INSERT INTO public.products(id,user_id,name,sale_price,stock)
 VALUES ('${productB}','${ownerB}','Producto previo B',25000,2);
COMMIT;
`;
  if(phase!=='check') throw new Error('invalid_probe_phase');
  return `BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${ownerA}',true);
SELECT set_config('request.jwt.claim.role','authenticated',true);
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.products WHERE id='${productA}' AND user_id='${ownerA}' AND name='Producto previo A' AND sale_price=21900 AND stock=3)
   OR EXISTS(SELECT 1 FROM public.products WHERE id='${productB}')
 THEN RAISE EXCEPTION 'upgrade_legacy_read_or_tenant_boundary_failed'; END IF;
END $$;
SELECT set_config('request.jwt.claim.sub','${ownerB}',true);
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.products WHERE id='${productB}' AND user_id='${ownerB}' AND name='Producto previo B' AND sale_price=25000 AND stock=2)
   OR EXISTS(SELECT 1 FROM public.products WHERE id='${productA}')
 THEN RAISE EXCEPTION 'upgrade_legacy_read_or_tenant_boundary_failed'; END IF;
END $$;
ROLLBACK;
`;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  try {const p=versionMigrationPlan(resolve('.'));process.stdout.write(JSON.stringify({
    baseline:p.baseline,unchanged:p.baseline_files.length,added:p.added_files.length,sha256:p.sha256},null,2)+'\n');}
  catch {process.stderr.write('No se pudo verificar el historial de migraciones. Usar un clon completo.\n');process.exitCode=2;}
}
