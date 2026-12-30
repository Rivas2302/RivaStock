import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';

// Only called after the disposable database and its network isolation are verified.
export async function runIsolatedScheduler({client,service,owner}) {
  const rpc=async(db,name,args={})=>{
    const {data,error}=await db.rpc(name,args);
    if(error) throw new Error('scheduler_rpc_failed');
    return data;
  };
  let automation,active=false,stage='readiness';
  try {
    if(!await rpc(service,'riva_ai_isolated_cron_ready'))
      return {status:'blocked',reason:'pg_cron_unavailable'};
    stage='fixture';
    const product=await client.from('products').insert({user_id:owner,name:'Producto para cron aislado',sale_price:1000,stock:1})
      .select('id').single();
    if(product.error) throw new Error('scheduler_fixture_failed');
    const manage=(action,id=null,data=null,revision=null)=>rpc(client,'ai_internal_automation_manage',
      {p_action:action,p_id:id,p_data:data,p_revision:revision});
    stage='create';
    const created=await manage('create',null,{name:'Cron aislado',kind:'low_stock',timezone:'UTC',weekday:1,hour:0,threshold:3});
    automation=created.items.find(x=>x.name==='Cron aislado');
    assert.ok(automation&&!automation.active&&created.scheduler_available);
    stage='activate';
    const enabled=await manage('activate',automation.id,null,automation.revision);
    automation=enabled.items.find(x=>x.id===automation.id);
    assert.ok(automation.active);
    active=true;
    stage='execution';
    const deadline=Date.now()+100000;
    let matches=[];
    while(Date.now()<deadline) {
      const history=await manage('history',automation.id);
      matches=history.filter(x=>x.result?.product_id===product.data.id);
      if(matches.length) break;
      await wait(3000);
    }
    assert.equal(matches.length,1);
    stage='pause';
    const paused=await manage('pause',automation.id,null,automation.revision);
    assert.equal(paused.items.find(x=>x.id===automation.id)?.active,false);
    active=false;
    return {status:'passed_isolated_flow',scope:'real_pg_cron_activation_execution_and_pause'};
  } catch {
    return {status:'failed',reason:'scheduler_execution_failed',stage};
  } finally {
    if(active&&automation) {
      await client.rpc('ai_internal_automation_manage',{p_action:'pause',p_id:automation.id,p_revision:automation.revision}).catch(()=>{});
    }
  }
}
