import test from 'node:test';
import assert from 'node:assert/strict';
import {runDelegation} from '../src/mcp/delegation.ts';

const id='20000000-0000-4000-8000-000000000002';
const context={id,name:'Stock',goal:'Revisar',model:'gpt-6-luna',effort:'high',rules:['Regla'],stamp:'a'.repeat(32)};
test('delegation returns only the answer after rechecking authority',async()=>{
 let lookups=0;
 const result=await runDelegation(id,'Consulta',async stamp=>{lookups++;if(stamp)assert.equal(stamp,context.stamp);return {ok:true,data:context};},
  async (c,q)=>{assert.equal(c.id,id);assert.equal(q,'Consulta');return 'Respuesta';},new AbortController().signal);
 assert.equal(lookups,2);
 assert.deepEqual(result,{ok:true,data:{agente:'Stock',respuesta:'Respuesta'}});
});
test('revocation, invalid context and cancellation suppress child output',async()=>{
 const signal=new AbortController();
 let calls=0;
 const revoked=await runDelegation(id,'Consulta',async stamp=>stamp?{ok:false}:{ok:true,data:context},
  async()=>{calls++;return 'Secreto';},signal.signal);
 assert.equal((revoked as {ok:boolean}).ok,false);
 const denied=await runDelegation(id,'Consulta',async()=>({ok:true,data:{...context,id:'otro'}}),
  async()=>{calls++;return 'Secreto';},signal.signal);
 assert.equal((denied as {ok:boolean}).ok,false);
 signal.abort();
 const cancelled=await runDelegation(id,'Consulta',async()=>({ok:true,data:context}),async()=>{calls++;return 'Secreto';},signal.signal);
 assert.equal((cancelled as {ok:boolean}).ok,false);
 assert.equal(calls,1);
});
