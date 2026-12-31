import assert from 'node:assert/strict';
import { runIsolatedLuna } from './ai-isolated-luna.mjs';

// Called only after the existing disposable-database guard and network checks.
// All writes use the isolated clients created by validate-ai-isolated.mjs.
async function rehearseTeachingReversal({service,client,other,owner}) {
  const rpc=async(db,name,args={})=>{
    const {data,error}=await db.rpc(name,args);
    if(error) throw new Error('rpc_failed');
    return data;
  };
  const paired=await rpc(client,'pair_ai_bridge_device',{p_name:'Reversión aislada'});
  assert.ok(paired.device_id);
  const worker=paired.device_id;
  const training=(action,text=null,id=null)=>rpc(client,'omni_training_manage',
    {p_action:action,p_text:text,p_id:id});
  const work=(action,id=null,text=null)=>rpc(service,'omni_training_worker',
    {p_action:action,p_owner:owner,p_worker:worker,p_id:id,p_text:text});
  const list=()=>training('list');
  const approve=async(id,phrase)=>{
    const simulation=await rpc(client,'ai_teaching_simulation_manage',{p_action:'create',p_candidate:id,
      p_questions:['¿Cuál es el mínimo mayorista de perfumes?']});
    assert.equal((await rpc(service,'ai_teaching_simulation_worker',
      {p_action:'claim',p_owner:owner,p_worker:worker}))?.id,simulation.id);
    // This is a SQL approval/reversal fixture, not a model evaluation.
    await rpc(service,'ai_teaching_simulation_worker',{p_action:'complete',p_owner:owner,p_worker:worker,
      p_id:simulation.id,p_result:{candidate:[{answer:phrase}]}});
    await rpc(client,'ai_teaching_regression_manage',{p_action:'review',p_candidate:id,
      p_simulation:simulation.id,p_expected:phrase});
    await training('approve',null,id);
  };
  const submit=async(text,replaces=null)=>{
    const rows=await training('submit',text,replaces);
    const candidate=rows.find(x=>x.status==='queued'&&(replaces?x.replaces_id===replaces:!x.replaces_id));
    assert.ok(candidate);
    assert.equal((await work('claim'))?.id,candidate.id);
    await work('complete',candidate.id,JSON.stringify({reply:'Propuesta de prueba.',proposal:text}));
    return candidate.id;
  };
  const original=await submit('El mínimo mayorista de perfumes es de cinco unidades.');
  await approve(original,'cinco unidades');
  const replacement=await submit('El mínimo mayorista de perfumes es de seis unidades.',original);
  await approve(replacement,'seis unidades');
  const rules=()=>rpc(service,'ai_teaching_rules',{p_owner:owner,p_destination:'atencion'});
  assert.ok((await rules()).some(x=>x.includes('seis unidades')));
  const foreign=await other.rpc('omni_training_manage',{p_action:'archive',p_id:replacement});
  assert.ok(foreign.error,'cross_tenant_write_must_fail');
  await training('restore',null,original);
  const restored=await service.from('omni_agent_training_turns').select('id')
    .eq('owner_uid',owner).eq('restored_from_id',original).eq('status','proposed').single();
  assert.ok(!restored.error);
  await approve(restored.data.id,'cinco unidades');
  const current=await rules();
  assert.ok(current.some(x=>x.includes('cinco unidades'))&&!current.some(x=>x.includes('seis unidades')));
  const versions=await list();
  assert.equal(versions.find(x=>x.id===replacement)?.status,'superseded');
  return {status:'passed_isolated_flow',scope:'teaching_version_restore_and_tenant_boundary',
    model_evaluation:'synthetic_sql_fixture'};
}

export async function runDirectedClosure({service,first,second,worker,home}) {
  const began=performance.now();
  let reversal,workerLuna;
  try {
    reversal=await rehearseTeachingReversal({service,client:second.client,other:first.client,owner:second.owner});
  } catch {reversal={status:'failed',scope:'teaching_version_restore_and_tenant_boundary',reason:'reversal_check_failed'};}
  if(home) {
    workerLuna=await runIsolatedLuna({service,client:first.client,owner:first.owner,worker,home,directed:true});
  } else workerLuna={status:'blocked',reason:'local_auth_file_missing'};
  return {status:reversal.status==='failed'||workerLuna.status==='failed'?'failed'
    :reversal.status==='passed_isolated_flow'&&workerLuna.status==='passed_isolated_flow'
      ?'passed_directed_checks':'blocked',
    reversal,worker_luna:workerLuna,elapsed_ms:Math.round(performance.now()-began),
    release_rollback:'requires_operational_rehearsal'};
}
