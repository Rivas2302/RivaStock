import test from 'node:test';
import assert from 'node:assert/strict';
import { isDeliveryFollowup, selectedFromReply, deliverySelection, deliveryFailureAnswer, addDeliveryContext,
  preserveDeliveryFallback, defaultFallback } from '../supabase/functions/_shared/omniDeliveryFollowup.ts';

const product={id:'p1',name:'Máquina de boxeo musical + guantes de box'};
const question='¿Puedo pasar a retirarlo o hacen envíos?';
const prior='Me interesa la maquina de boxeo';
const reply='¡Dale! Está disponible.\n'+product.name+' · $60.000';
function fixture() {
  const at=n=>new Date(Date.now()-n*60000).toISOString();
  const tables={
    omni_suggestions:[{id:'s',owner_uid:'o',worker_id:'w',conversation_id:'c',version:2,status:'processing',
      lease_until:at(-10),sources:{documents:[{title:'Entrega'}],stockQuery:null}}],
    omni_conversations:[{id:'c',owner_uid:'o',version:2,control:'suggest'}],
    omni_settings:[{owner_uid:'o',agent_full_stock:true,auto_reply_enabled:true,agent_fallback:defaultFallback}],
    omni_messages:[
      {id:'1',owner_uid:'o',conversation_id:'c',direction:'incoming',status:'received',body:prior,occurred_at:at(25)},
      {id:'2',owner_uid:'o',conversation_id:'c',direction:'outgoing',status:'read',body:reply,occurred_at:at(24)},
      {id:'3',owner_uid:'o',conversation_id:'c',direction:'incoming',status:'received',body:question,occurred_at:at(1)}],
    products:[{...product,user_id:'o',stock:1,category:'Juguetes',description:'',catalog_only:false}],
  };
  class Query {
    constructor(name){this.rows=tables[name];this.filters=[];this.orders=[];}
    select(){return this;}
    eq(k,v){this.filters.push(r=>r[k]===v);return this;}
    neq(k,v){this.filters.push(r=>r[k]!==v);return this;}
    not(k,op,v){this.filters.push(r=>r[k]!==v);return this;}
    gt(k,v){this.filters.push(r=>r[k]>v);return this;}
    lt(k,v){this.filters.push(r=>r[k]<v);return this;}
    in(k,vs){this.filters.push(r=>vs.includes(r[k]));return this;}
    order(k,{ascending}){this.orders.push((a,b)=>(ascending?1:-1)*String(a[k]).localeCompare(String(b[k])));return this;}
    limit(n){this.n=n;return this;}
    update(v){this.changes=v;return this;}
    async maybeSingle(){return {data:this.run()[0]??null,error:null};}
    run(){let rows=this.rows.filter(r=>this.filters.every(f=>f(r)));
      if(this.orders.length) rows.sort((a,b)=>this.orders.map(f=>f(a,b)).find(v=>v!==0)??0);
      if(this.n) rows=rows.slice(0,this.n);
      if(this.changes) rows.forEach(r=>Object.assign(r,this.changes));
      return rows;}
    then(resolve){return Promise.resolve({data:this.run(),error:null}).then(resolve);}
  }
  return {tables,from:name=>new Query(name),rpc:async(name,args)=>{
    if(name==='ai_omni_pending_question') return {data:question,error:null};
    if(name==='ai_omni_verified_local_delivery') return {data:null,error:null};
    if(name==='ai_omni_stock_page') return {data:{stockQuery:args.p_question,products:[
      {...product,price:60000,availability:'in_stock'},{id:'p2',name:'Marcadores'}]},error:null};
    throw Error('Unexpected RPC');
  }};
}

test('recognizes implicit delivery questions and rejects a new subject',()=>{
  assert.equal(isDeliveryFollowup(question),true);
  assert.equal(isDeliveryFollowup('¿Hacen envíos de auriculares?'),false);
  assert.equal(selectedFromReply(prior,reply,[product])?.id,'p1');
  assert.equal(selectedFromReply(prior,reply,[product,{...product,id:'p2'}]),null);
});
test('preserves policy and selected live product without adding other items',async()=>{
  const db=fixture();
  const result=await addDeliveryContext(db,'o','w','s',{products:[],rules:['Política'],task_state:{existing:true,search_notice:'old'}});
  assert.equal(result.products.length,1);
  assert.equal(result.products[0].id,'p1');
  assert.deepEqual(result.rules,['Política']);
  assert.equal(result.task_state.existing,true);
  assert.equal(result.task_state.producto_seleccionado,product.name);
  assert.equal(db.tables.omni_suggestions[0].sources.products[0].id,'p1');
});
test('fallback stays scoped to the current authorized turn',async()=>{
  const db=fixture(), selection=await deliverySelection(db,'o','w','s');
  assert.equal(selection.product.id,'p1');
  assert.match(await deliveryFailureAnswer(db,'o',selection),/Máquina de boxeo/);
  const verified={...db,rpc:async()=>({data:{answer:'Tarifa verificada'},error:null})};
  assert.equal(await deliveryFailureAnswer(verified,'o',selection),null);
  assert.equal(await deliverySelection(db,'other','w','s'),null);
  Object.assign(db.tables.omni_suggestions[0],{status:'ready',answer:defaultFallback});
  db.tables.omni_conversations[0].version=3;
  await preserveDeliveryFallback(db,'o',selection);
  assert.equal(db.tables.omni_suggestions[0].answer,defaultFallback);
  db.tables.omni_conversations[0].version=2;
  await preserveDeliveryFallback(db,'o',selection);
  assert.match(db.tables.omni_suggestions[0].answer,/Máquina de boxeo/);
});
