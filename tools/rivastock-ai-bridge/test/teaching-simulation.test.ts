import test from 'node:test';
import assert from 'node:assert/strict';
import { runTeachingSimulation, selectSimulationProducts } from '../src/omnichannel/simulation.ts';

test('synthetic catalog keeps budget and excludes previously shown items on more', () => {
  const first=selectSimulationProducts('Busco auriculares hasta $30.000',[],[]);
  assert.deepEqual(first.map(p=>p.id),['aur-1','aur-2','aur-3']);
  assert.deepEqual(selectSimulationProducts('¿Tenés más opciones?',['Busco auriculares hasta $30.000'],['aur-1','aur-2']).map(p=>p.id),['aur-3']);
  assert.deepEqual(selectSimulationProducts('Ahora parlantes',['Busco auriculares hasta $30.000'],[]).map(p=>p.id),['par-1']);
});

test('comparison uses independent histories and the same model and effort', async () => {
  const prompts:string[]=[];
  const result=await runTeachingSimulation({id:'test',questions:['Busco auriculares hasta $30.000','¿Tenés más opciones?'],
    current_rules:['Regla anterior'],candidate_rules:['Regla nueva'],model:'codex-luna'},async request=>{
    assert.equal(request.model,'gpt-6-luna'); assert.equal(request.effort,'xhigh');
    prompts.push(request.prompt);
    return prompts.length%2===1?'[[PRODUCTO:00000000-0000-4000-8000-000000000001]]':'[[PRODUCTO:00000000-0000-4000-8000-000000000002]]';
  });
  assert.equal(prompts.length,4);
  assert.match(prompts[0],/Regla anterior/); assert.doesNotMatch(prompts[0],/Regla nueva/);
  assert.match(prompts[2],/Regla nueva/); assert.doesNotMatch(prompts[2],/Regla anterior/);
  assert.doesNotMatch(prompts[2],/Auricular S20 Rosa.*HISTORIAL RECIENTE/);
  assert.deepEqual(result.current[0].shown_ids,['aur-1']);
  assert.deepEqual(result.candidate[1].selected_ids,['aur-2','aur-3']);
});

test('simulation fails closed without the configured provider', async () => {
  await assert.rejects(runTeachingSimulation({id:'test',questions:['Busco auriculares'],current_rules:[],candidate_rules:[],model:'codex-luna'}),/Codex/);
});

test('regression replay runs only the candidate branch',async()=>{
  let calls=0;
  const result=await runTeachingSimulation({id:'replay',questions:['Busco S20'],current_rules:['Anterior'],
    candidate_rules:['Nueva'],model:'codex-luna',regression_replay:true},async request=>{
    calls++;assert.match(request.prompt,/Nueva/);return 'Auricular S20 Rosa';
  });
  assert.equal(calls,1);assert.deepEqual(result.current,[]);assert.deepEqual(result.candidate[0].shown_ids,['aur-1']);
});

test('a cancelled simulation never invokes the provider',async()=>{
  let called=false;
  await assert.rejects(runTeachingSimulation({id:'test',questions:['Busco auriculares'],current_rules:[],
    candidate_rules:[],model:'codex-luna'},async()=>{called=true;return 'Respuesta';},undefined,async()=>false),/cancelada/);
  assert.equal(called,false);
});

test('staged changes use the candidate model and Skills only in the candidate branch',async()=>{
  const calls:Array<{model:string;prompt:string}>=[];
  const result=await runTeachingSimulation({id:'change',questions:['Garantía de auriculares'],
    current_rules:[],candidate_rules:[],model:'codex-luna',candidate_model:'codex-astra',change_protocol:1,
    skills_by_turn:[[]],candidate_skills_by_turn:[[{document_id:'doc',version_id:'v',revision:'r',
      title:'Garantía',description:'Procedimiento',steps:'Solicitar comprobante'}]]},async request=>{
    calls.push({model:request.model,prompt:request.prompt});return 'Necesito el comprobante.';
  });
  assert.equal(calls[0].model,'gpt-6-luna');assert.equal(calls[1].model,'gpt-6-astra');
  assert.doesNotMatch(calls[0].prompt,/Solicitar comprobante/);
  assert.match(calls[1].prompt,/Solicitar comprobante/);
  assert.equal(result.change_protocol,1);
});

test('destination review uses internal instructions and isolates proposed Skills',async()=>{
  const prompts:string[]=[];
  const result=await runTeachingSimulation({id:'sales',questions:['¿Cómo reviso la garantía?'],current_rules:['Regla ventas'],
    candidate_rules:['Regla ventas'],model:'codex-luna',change_protocol:1,simulation_destination:'ventas',
    skills_by_turn:[[]],candidate_skills_by_turn:[[{document_id:'doc',version_id:'v',revision:'r',
      title:'Garantía',description:'Procedimiento',steps:'Solicitar comprobante'}]]},async request=>{
    prompts.push(request.prompt);return 'Revisá la documentación.';
  });
  assert.equal(prompts.length,2);
  for(const prompt of prompts){assert.match(prompt,/DESTINO DE LA PRUEBA: ventas/);assert.match(prompt,/asistente interno/);}
  assert.doesNotMatch(prompts[0],/Solicitar comprobante/);
  assert.match(prompts[1],/Solicitar comprobante/);
  assert.equal(result.destination_review_protocol,1);
  assert.equal(result.simulation_destination,'ventas');
});

test('simulation uses production price references, preserves fixture aliases and rejects unverified amounts',async()=>{
  const job={id:'price',questions:['Busco auriculares hasta $30.000','¿Tenés más opciones?'],current_rules:[],candidate_rules:[],model:'codex-luna',regression_replay:true};
  const result=await runTeachingSimulation(job,async request=>{
    assert.match(request.prompt,/productReference/);
    if(request.prompt.includes('[[PRODUCTO:00000000-0000-4000-8000-000000000001]]'))return '[[PRODUCTO:00000000-0000-4000-8000-000000000001]]';
    return '[[PRODUCTO:00000000-0000-4000-8000-000000000002]]';
  });
  assert.match(result.candidate[0].answer,/21[.,]900/);
  assert.deepEqual(result.candidate[0].shown_ids,['aur-1']);
  assert.match(result.candidate[1].answer,/25[.,]900/);
  assert.deepEqual(result.candidate[1].selected_ids,['aur-2','aur-3']);
  await assert.rejects(runTeachingSimulation({...job,questions:[job.questions[0]]},async()=> 'Auricular S20 Rosa cuesta $1.000.'),/respaldada/);
});
