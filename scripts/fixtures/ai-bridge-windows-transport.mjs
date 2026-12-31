// Test-only transport. Loaded exclusively by the isolated release rehearsal.
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const data=process.env.RIVA_CERT_DATA;
if(!data) throw new Error('missing_cert_data');
const version=process.cwd().match(/[\\/]versions[\\/](\d+\.\d+\.\d+)(?:[\\/]|$)/)?.[1]??'launcher';
globalThis.fetch=async(input,init={})=>{
  const url=new URL(typeof input==='string'?input:input.url??String(input));
  if(url.href==='https://updates.invalid/downloads/rivastock-ai-bridge-manifest.json') {
    return new Response(readFileSync(join(data,'candidate-manifest.json')));
  }
  if(url.href==='https://updates.invalid/downloads/rivastock-ai-bridge-2.4.31.tgz') {
    return new Response(readFileSync(join(data,'candidate.tgz')));
  }
  if(url.href!=='https://bridge.invalid/endpoint') throw new Error('external_request_blocked');
  const body=JSON.parse(init.body);
  appendFileSync(join(data,'events.jsonl'),JSON.stringify({action:body.action,version})+'\n');
  if(body.action==='worker_start'&&(process.env.RIVA_CERT_FAIL_START==='1'
    ||(version==='2.4.31'&&existsSync(join(data,'fail-candidate'))))) {
    return Response.json({error:'fixture startup rejected'},{status:500});
  }
  if(body.action==='worker_update_prepare') return Response.json({data:{ready:true}});
  if(body.action==='worker_wait') {
    await delay(15000,undefined,{signal:init.signal});
    return Response.json({work:{}});
  }
  if(body.action==='worker_workspace') return Response.json({files:[]});
  if(body.action==='worker_chat_tombstones') return Response.json({tombstones:[]});
  return Response.json({});
};
