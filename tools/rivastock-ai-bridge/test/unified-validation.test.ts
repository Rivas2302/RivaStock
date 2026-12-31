import test from 'node:test';
import assert from 'node:assert/strict';
import { parseTrainingReply, boundedEmbedding } from '../src/omnichannel/training.ts';
import { CHANGE_PREVIEW_TOOL, findReadTool, validateToolArguments } from '../src/mcp/toolDefinitions.ts';
import { readTeachingMediaBytes } from '../src/omnichannel/teachingMedia.ts';
import { createInferenceQueue } from '../src/omnichannel/inferenceQueue.ts';
import { selectSimulationProducts } from '../src/omnichannel/simulation.ts';
import { runDelegation } from '../src/mcp/delegation.ts';

const training:Array<[string,string,unknown]>=[
 ['question produces no rule','{"reply":"¿Qué querés saber?","proposal":null}',{reply:'¿Qué querés saber?',proposal:null}],
 ['concrete rule','{"reply":"Listo","proposal":"Ofrecer retiro"}',{reply:'Listo',proposal:'Ofrecer retiro'}],
 ['fenced response','```json\n{"reply":"Entendido","proposal":null}\n```',{reply:'Entendido',proposal:null}],
 ['trim response','{"reply":"  Bien  ","proposal":"  Retiro  "}',{reply:'Bien',proposal:'Retiro'}],
 ['missing proposal is conversational','{"reply":"Bien"}',{reply:'Bien',proposal:null}],
 ['malformed JSON','{',null],['missing reply','{"proposal":"Retiro"}',null],['short reply','{"reply":"x"}',null],
 ['long reply',JSON.stringify({reply:'x'.repeat(2001)}),null],['numeric proposal','{"reply":"Bien","proposal":4}',null],
 ['short proposal','{"reply":"Bien","proposal":"x"}',null],['oversized proposal',JSON.stringify({reply:'Bien',proposal:'x'.repeat(1201)}),null],
];
for(const [name,input,expected] of training)test('teaching contract · '+name,()=>assert.deepEqual(parseTrainingReply(input),expected));

const id='10000000-0000-4000-8000-000000000001';
const changes:Array<[string,unknown,boolean]>=[
 ['create product',{accion:'product.create',parametros:{nombre:'S20',precio_venta:20000}},true],
 ['negative price',{accion:'product.create',parametros:{nombre:'S20',precio_venta:-1}},false],
 ['missing product name',{accion:'product.create',parametros:{precio_venta:20000}},false],
 ['extra owner field',{accion:'product.create',parametros:{nombre:'S20',precio_venta:2,owner_uid:id}},false],
 ['update without changes',{accion:'product.update',parametros:{product_id:id}},false],
 ['update price',{accion:'product.update',parametros:{product_id:id,precio_venta:23000}},true],
 ['zero stock movement',{accion:'stock.adjust',parametros:{product_id:id,cantidad:0,motivo:'Ajuste'}},false],
 ['stock movement without reason',{accion:'stock.adjust',parametros:{product_id:id,cantidad:2}},false],
 ['invalid stock id',{accion:'stock.adjust',parametros:{product_id:'otro',cantidad:2,motivo:'Ajuste'}},false],
 ['unknown action',{accion:'sql.execute',parametros:{query:'x'}},false],
 ['announcement visibility',{accion:'catalog.announcement',parametros:{texto:'Oferta',activa:true}},true],
 ['extra action field',{accion:'catalog.announcement',parametros:{texto:'Oferta',activa:true},confirmado:true},false],
];
for(const [name,input,valid] of changes)test('action contract · '+name,()=>assert.equal(validateToolArguments(CHANGE_PREVIEW_TOOL,input),valid));

const endpoint='https://project.supabase.co/functions/v1/ai-bridge';
const url='https://project.supabase.co/storage/v1/object/sign/ai-teaching-media/a/b/input?token=test';
const response=(body:BodyInit|null,init?:ResponseInit)=>async()=>new Response(body,init);
test('media contract · valid private download',async()=>assert.equal((await readTeachingMediaBytes(url,endpoint,response('abc') as typeof fetch)).toString(),'abc'));
test('media contract · foreign origin blocked before fetch',async()=>{
 let calls=0;await assert.rejects(readTeachingMediaBytes(url.replace('project.supabase.co','other.example'),endpoint,async()=>{calls++;return new Response('x');}),/inválido/);assert.equal(calls,0);
});
test('media contract · public bucket blocked',async()=>assert.rejects(readTeachingMediaBytes(url.replace('/sign/','/public/'),endpoint,response('x') as typeof fetch),/inválido/));
test('media contract · URL credentials blocked',async()=>assert.rejects(readTeachingMediaBytes(url.replace('https://','https://user:pass@'),endpoint,response('x') as typeof fetch),/inválido/));
test('media contract · missing data rejected',async()=>assert.rejects(readTeachingMediaBytes(url,endpoint,response(null) as typeof fetch),/disponible/));
test('media contract · HTTP error rejected',async()=>assert.rejects(readTeachingMediaBytes(url,endpoint,response('error',{status:403}) as typeof fetch),/disponible/));
test('media contract · advertised oversize rejected',async()=>assert.rejects(readTeachingMediaBytes(url,endpoint,response('x',{headers:{'content-length':String(17*1024*1024)}}) as typeof fetch),/disponible/));
test('media contract · streaming oversize rejected',async()=>assert.rejects(readTeachingMediaBytes(url,endpoint,response(new Uint8Array(16*1024*1024+1)) as typeof fetch),/grande/));

test('queue contract · invalid capacity rejected',()=>assert.throws(()=>createInferenceQueue(0)));
test('queue contract · fractional capacity rejected',()=>assert.throws(()=>createInferenceQueue(1.5)));
test('queue contract · returns work result',async()=>assert.equal(await createInferenceQueue(1)(async()=>42),42));
test('queue contract · releases slot after failure',async()=>{
 const run=createInferenceQueue(1);await assert.rejects(run(async()=>{throw Error('falló');}));assert.equal(await run(async()=>7),7);
});
test('queue contract · foreground precedes background',async()=>{
 const run=createInferenceQueue(1),order:string[]=[];let release!:()=>void;
 const first=run(()=>new Promise<void>(r=>{release=r;}));
 const background=run(async()=>{order.push('background');},true);
 const foreground=run(async()=>{order.push('foreground');});
 release();await Promise.all([first,background,foreground]);assert.deepEqual(order,['foreground','background']);
});
test('queue contract · preserves foreground FIFO',async()=>{
 const run=createInferenceQueue(1),order:number[]=[];let release!:()=>void;
 const first=run(()=>new Promise<void>(r=>{release=r;}));
 const rest=[1,2,3].map(n=>run(async()=>{order.push(n);}));release();await Promise.all([first,...rest]);assert.deepEqual(order,[1,2,3]);
});
test('queue contract · bounded parallelism',async()=>{
 const run=createInferenceQueue(2);let active=0,peak=0;
 await Promise.all(Array.from({length:8},()=>run(async()=>{active++;peak=Math.max(peak,active);await new Promise(r=>setTimeout(r,2));active--;})));
 assert.equal(peak,2);
});
test('queue contract · failed work does not strand waiting work',async()=>{
 const run=createInferenceQueue(1);let release!:()=>void;
 const first=run(()=>new Promise<void>((_,reject)=>{release=()=>reject(Error('falló'));}));
 const second=run(async()=>5);release();await assert.rejects(first);assert.equal(await second,5);
});
test('queue contract · background FIFO when idle',async()=>{
 const run=createInferenceQueue(1),order:number[]=[];let release!:()=>void;
 const first=run(()=>new Promise<void>(r=>{release=r;}));const rest=[1,2].map(n=>run(async()=>{order.push(n);},true));
 release();await Promise.all([first,...rest]);assert.deepEqual(order,[1,2]);
});
test('queue contract · embedding timeout falls back',async()=>assert.equal(await boundedEmbedding(new Promise(()=>{}),5),null));

test('catalog contract · joystick model',()=>assert.deepEqual(selectSimulationProducts('Joystick PS3',[],[]).map(p=>p.id),['joy-1']));
test('catalog contract · perfume digit-first model',()=>assert.deepEqual(selectSimulationProducts('Perfume 9PM',[],[]).map(p=>p.id),['per-1']));
test('catalog contract · second delivered option',()=>assert.deepEqual(selectSimulationProducts('El segundo',[],['aur-2','aur-1'],['aur-2','aur-1']).map(p=>p.id),['aur-1']));
test('catalog contract · requested color for second model',()=>assert.deepEqual(selectSimulationProducts('El segundo en azul',[],['aur-1','aur-2'],['aur-1','aur-2']).map(p=>p.id),['aur-2']));
test('catalog contract · missing variant is not substituted',()=>assert.deepEqual(selectSimulationProducts('El segundo en verde',[],['aur-1','aur-2'],['aur-1','aur-2']),[]));
test('permission contract · skill reader rejects extra tenant parameter',()=>{
 const tool=findReadTool('skill_leer')!;
 assert.equal(validateToolArguments(tool,{document_id:id,version_id:id,revision:id,owner_uid:id}),false);
});
test('permission contract · unknown tool is absent',()=>assert.equal(findReadTool('terminal'),undefined));
test('permission contract · delegation cannot leak after revocation',async()=>{
 const c={id,name:'Stock',goal:'Consultar',model:'gpt-6-luna',effort:'xhigh',rules:[],stamp:'a'.repeat(32)};
 const result=await runDelegation(id,'Consulta',async stamp=>stamp?{ok:false}:{ok:true,data:c},async()=> 'Dato privado',new AbortController().signal);
 assert.equal((result as {ok:boolean}).ok,false);
});
