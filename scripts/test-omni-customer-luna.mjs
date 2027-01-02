// Real provider probe. Uses the caller's CODEX_HOME. Never sends customer data.
import assert from 'node:assert/strict';
import {isAbsolute} from 'node:path';
import {pathToFileURL} from 'node:url';
import {processCustomerIntelligence} from '../tools/rivastock-ai-bridge/src/omnichannel/customerIntelligence.ts';
const sdk=process.env.CODEX_SDK_MODULE || new URL('../tools/rivastock-ai-bridge/node_modules/@openai/codex-sdk/dist/index.js',import.meta.url).href;
const {Codex}=await import(isAbsolute(sdk)?pathToFileURL(sdk).href:sdk);
const first='60000000-0000-4000-8000-000000000001',second='60000000-0000-4000-8000-000000000002';
const base={conversation_id:'40000000-0000-4000-8000-000000000001',token:'synthetic',linked:true,
  brief:{},facts:[],notes:[]};
const message=(id,body)=>({id,body,direction:'incoming',occurred_at:'2027-01-01T12:00:00Z'});
async function generate({prompt,model,signal}){
  const codex=new Codex({config:{features:{shell_tool:false,view_image:false,sleep_tool:false}}});
  const thread=codex.startThread({model,modelReasoningEffort:'low',workingDirectory:process.cwd(),
    skipGitRepoCheck:true,sandboxMode:'read-only',approvalPolicy:'never',networkAccessEnabled:false,webSearchMode:'disabled'});
  try{
    const turn=await thread.run(prompt,{signal,outputSchema:{type:'object',properties:{text:{type:'string'}},
      required:['text'],additionalProperties:false}});
    const raw=turn.finalResponse;
    if(typeof raw!=='string')throw new Error('missing final response');
    let wrapped;
    try{wrapped=JSON.parse(raw);}catch{throw new Error('invalid JSON final response');}
    if(typeof wrapped?.text!=='string')throw new Error('invalid JSON response wrapper');
    return wrapped.text;
  }catch(e){
    const m=String(e?.message??'');
    const reason=/network|connect|dns|resolve|proxy|timed out/i.test(m)?'conexión':
      /model.{0,100}(unsupported|not supported|not found|does not exist|not available|not enabled)|unsupported model/i.test(m)?'modelo no disponible':
      /auth|login|sign.in|credential|401/i.test(m)?'autenticación':
      /sandbox|access denied|permission denied|eacces|eperm/i.test(m)?'permisos del entorno':
      /enoent|not found|cannot find/i.test(m)?'ejecutable o recurso ausente':
      /config|unknown|invalid|400/i.test(m)?'configuración rechazada':'error del proveedor';
    const flags=['unexpected argument','required arguments','failed to parse','failed to initialize','failed to start',
      'failed to create','failed to write','error decoding','output schema','invalid type','unknown field',
      'not supported','not available','rate limit','sandbox','exited with code','access denied','invalid value',
      'invalid json','missing final response','unexpected token','unexpected non-whitespace','failed to parse',
      'failed to read','unknown variant','invalid argument','quota','timed out','deadline','terminated','killed']
      .filter(s=>m.toLowerCase().includes(s));
    const statuses=[...new Set(m.match(/\b(?:400|401|403|404|408|429|500|502|503)\b/g)??[])];
    const kind=['Error','TypeError','SyntaxError','AbortError','TimeoutError'].includes(e?.name)?e.name:'otro';
    throw new Error('Luna no disponible. Causa: '+reason+'; tipo: '+kind+'; indicadores: '+flags.join(', ')+'; HTTP: '+statuses.join(',')+'.');
  }
}
const scenarios=[
  {...base,messages:[message(first,'Me llamo Ana. Mi dirección es San Martín 123, General Pico. Prefiero recibir los pedidos por la tarde.')]},
  {...base,brief:{need:'Entrega'},facts:[{key:'address',value:'San Martín 123',protected:false,blocked:false}],
    messages:[message(second,'Cambié de dirección. Ahora vivo en Belgrano 456, General Pico.')]},
  {...base,linked:false,messages:[message(first,'¿Tienen auriculares azules? Quiero consultar el envío.')]},
];
const evidence=[];
for(const [i,job] of scenarios.entries()){
  const start=Date.now(),r=await processCustomerIntelligence(job,generate);
  if(i===0)assert.ok(r.facts.some(f=>f.key==='address'&&f.value.includes('123')),'Falta dirección inicial');
  if(i===1)assert.ok(r.facts.some(f=>f.key==='address'&&f.value.includes('456')),'Falta corrección');
  if(i===2)assert.equal(r.facts.length,0);
  evidence.push({scenario:i+1,passed:true,facts:r.facts.map(f=>f.key),notes:r.notes.length,elapsed_ms:Date.now()-start});
}
console.log(JSON.stringify({provider:'gpt-6-luna',synthetic:true,results:evidence},null,2));
