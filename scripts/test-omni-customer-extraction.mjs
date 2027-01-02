import test from 'node:test';
import assert from 'node:assert/strict';
import {customerIntelligencePrompt,parseCustomerIntelligence,processCustomerIntelligence}
  from '../tools/rivastock-ai-bridge/src/omnichannel/customerIntelligence.ts';
const id='60000000-0000-4000-8000-000000000001';
const job={conversation_id:'private-id',token:'lease-secret',linked:true,brief:{},facts:[],notes:[],
  messages:[{id,direction:'incoming',body:'Ahora vivo en Belgrano 456. Prefiero azul.',occurred_at:'2027-01-01T12:00:00Z'}]};
const reply={brief:{need:'Consultar entrega',discussed:'Dirección actualizada',agreed:'',pending:'Confirmar entrega'},
  facts:[{key:'address',value:'Belgrano 456',quote:'Ahora vivo en Belgrano 456',message_id:id,verification:'confirmed'}],
  notes:[{category:'preferencia',body:'Prefiere azul',quote:'Prefiero azul',message_id:id,verification:'confirmed'}]};
test('uses Luna and requires literal evidence, with no lease token in the prompt',async()=>{
  assert.ok(!customerIntelligencePrompt(job).includes('lease-secret'));
  const result=await processCustomerIntelligence(job,async request=>{
    assert.equal(request.model,'gpt-6-luna');return JSON.stringify(reply);
  });
  assert.equal(result.facts[0].value,'Belgrano 456');assert.equal(result.notes.length,1);
});
test('drops fabricated, sensitive and protected facts and never stores unlinked facts',()=>{
  const data=structuredClone(reply);
  data.facts.push({...data.facts[0],key:'province',value:'Córdoba'},
    {...data.facts[0],key:'name',value:'contraseña',quote:'contraseña'});
  const protectedJob={...job,facts:[{key:'address',value:'Anterior',protected:true,blocked:false}]};
  assert.equal(parseCustomerIntelligence(JSON.stringify(data),protectedJob).facts.length,0);
  assert.equal(parseCustomerIntelligence(JSON.stringify(reply),{...job,linked:false}).facts.length,0);
  assert.equal(parseCustomerIntelligence('invalid',job),null);
});
test('does not replace a protected or resolved note',()=>{
  const data=structuredClone(reply);data.notes[0].existing_id='note-id';
  const previous={id:'note-id',body:'Anterior',category:'preferencia',protected:true,resolved:false};
  assert.equal(parseCustomerIntelligence(JSON.stringify(data),{...job,notes:[previous]}).notes.length,0);
});

test('does not invoke the provider after a foreground interruption',async()=>{
  const c=new AbortController();c.abort();let called=false;
  await assert.rejects(()=>processCustomerIntelligence(job,async()=>{called=true;return ''},c.signal));
  assert.equal(called,false);
});