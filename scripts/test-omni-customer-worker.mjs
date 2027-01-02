// Exercise the actual Bridge loop with an isolated transport and synthetic data.
import assert from 'node:assert/strict';
import {createRequire,Module} from 'node:module';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
const require=createRequire(process.env.RIVASTOCK_TEST_MODULE_ROOT
  ? resolve(process.env.RIVASTOCK_TEST_MODULE_ROOT,'package.json') : import.meta.url);
const {build}=require('esbuild');
const root=process.cwd();
const bundle=await build({stdin:{contents:"export {runOmnichannelLoop} from './tools/rivastock-ai-bridge/src/omnichannel/loop.ts'",
  resolveDir:root,loader:'ts'},bundle:true,platform:'node',format:'cjs',packages:'external',write:false,
  plugins:[{name:'unused-model-runtime',setup(b){
    b.onResolve({filter:/^@huggingface\/transformers$/},()=>({path:'transformers',namespace:'unused-model'}));
    b.onLoad({filter:/.*/,namespace:'unused-model'},()=>({loader:'js',contents:
      'export const env={}; export function pipeline(){throw new Error("Unexpected model call");}' }));
  }}],
  define:{'import.meta.url':JSON.stringify(pathToFileURL(resolve(root,'.omni-worker-test.cjs')).href)}});
const module=new Module(resolve(root,'.omni-worker-test.cjs'));
module.filename=resolve(root,'.omni-worker-test.cjs');module.paths=require.resolve.paths('esbuild');
module._compile(bundle.outputFiles[0].text,module.filename);
const {runOmnichannelLoop}=module.exports;
const id='60000000-0000-4000-8000-000000000001';
const job={conversation_id:'40000000-0000-4000-8000-000000000001',token:'70000000-0000-4000-8000-000000000001',
  linked:true,brief:{},facts:[],notes:[],messages:[{id,direction:'incoming',body:'Mi dirección es Belgrano 456',
    occurred_at:'2027-01-01T12:00:00Z'}]};
let stopping=false,claimed=false,written;
const actions=[];
await runOmnichannelLoop({endpoint:'http://isolated.invalid/omni-worker',token:'test-only',
  workerId:'20000000-0000-4000-8000-000000000001',isStopping:()=>stopping,canProcess:()=>true,log:()=>{},
  runtime:{wait:ms=>new Promise(r=>setTimeout(r,Math.min(ms,10))),fetch:async(_url,init)=>{
    const body=JSON.parse(init.body);actions.push(body.action);
    let data=null;
    if(body.action==='customer_memory_claim'&&!claimed){claimed=true;data=job;}
    if(body.action==='customer_memory_write'){written=body;stopping=true;data={stored:true};}
    if(body.action==='media_config')data={enabled:false};
    return new Response(JSON.stringify({data}),{status:200,headers:{'content-type':'application/json'}});
  }},
  generateCodex:async request=>{
    assert.equal(request.model,'gpt-6-luna');
    return JSON.stringify({brief:{need:'Entrega',discussed:'Dirección',agreed:'',pending:''},
      facts:[{key:'address',value:'Belgrano 456',quote:'Mi dirección es Belgrano 456',message_id:id,verification:'confirmed'}],notes:[]});
  }});
assert.equal(written.token,job.token);assert.equal(written.conversation_id,job.conversation_id);
assert.equal(written.result.facts[0].value,'Belgrano 456');
assert.ok(!actions.includes('complete'));assert.ok(!actions.includes('send'));
console.log('Bridge OK: trabajo privado procesado sin envío, con proveedor y transporte simulados.');

let stopped=false,started=false,offered=false,deferred=false;
const timeout=setTimeout(()=>{stopped=true;},5000);
try {
  await runOmnichannelLoop({endpoint:'http://isolated.invalid/omni-worker',token:'test-only',
    workerId:'20000000-0000-4000-8000-000000000001',isStopping:()=>stopped,canProcess:()=>true,log:()=>{},
    runtime:{wait:()=>new Promise(r=>setTimeout(r,1)),fetch:async(_url,init)=>{
      const body=JSON.parse(init.body);let data=null;
      if(body.action==='customer_memory_claim'&&!started)data=job;
      if(body.action==='claim'&&started&&!offered){offered=true;data={id:'50000000-0000-4000-8000-000000000001',question:'Consulta'};}
      if(body.action==='customer_memory_defer'){deferred=true;stopped=true;data={stored:true};}
      if(body.action==='customer_memory_fail')throw Error('An interruption must not consume a retry');
      return new Response(JSON.stringify({data}),{status:200});
    }},
    generateCodex:async request=>{
      if(started)throw Error('Foreground fixture ended');
      started=true;
      return new Promise((_,reject)=>{
        if(request.signal.aborted){reject(request.signal.reason);return;}
        request.signal.addEventListener('abort',()=>reject(request.signal.reason),{once:true});
      });
    }});
  assert.equal(offered,true);assert.equal(deferred,true);
  console.log('Bridge OK: un turno entrante interrumpe y difiere la memoria privada.');
} finally {clearTimeout(timeout);}