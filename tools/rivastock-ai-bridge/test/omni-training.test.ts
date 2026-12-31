import test from 'node:test';
import assert from 'node:assert/strict';
import { boundedEmbedding, parseTrainingReply, trainingPrompt } from '../src/omnichannel/training.ts';
import { buildAgentPrompt } from '../src/omnichannel/generate.ts';
import { agentTextModel } from '../src/omnichannel/types.ts';

test('training proposals are validated and keep questions separate from approved rules', () => {
  assert.deepEqual(parseTrainingReply('{"reply":"Entendido","proposal":"Ofrecer retiro"}'), {reply:'Entendido',proposal:'Ofrecer retiro'});
  assert.deepEqual(parseTrainingReply('{"reply":"¿Qué querés practicar?","proposal":null}'), {reply:'¿Qué querés practicar?',proposal:null});
  assert.equal(parseTrainingReply('no es JSON'),null);
  assert.equal(parseTrainingReply('{"reply":"Ok","proposal":42}'),null);
  const prompt=trainingPrompt({id:'1',instruction:'Corregí la regla',history:[],rules:['Ofrecer retiro'],replacesId:'2'});
  assert.match(prompt,/Ofrecer retiro/);
  assert.match(prompt,/Solo se activa/);
  const answer=buildAgentPrompt({question:'Me gusta el S20',sources:[],products:[],model:'codex-luna',rules:['Ofrecer retiro']});
  assert.match(answer,/ENSEÑANZAS APROBADAS/);
  assert.match(answer,/Ofrecer retiro/);
  assert.equal(agentTextModel(undefined),'codex-luna');
  assert.equal(agentTextModel('qwen-0.6b'),'qwen-0.6b');
});

test('cold or failed embeddings do not block a response', async () => {
  assert.equal(await boundedEmbedding(Promise.resolve([1]), 50) instanceof Array,true);
  assert.equal(await boundedEmbedding(new Promise(() => {}), 5),null);
  assert.equal(await boundedEmbedding(Promise.reject(new Error('cold')), 50),null);
});

test('multiple independent proposals are validated without silently dropping rules',()=>{
  assert.deepEqual(parseTrainingReply('{"reply":"Preparé dos reglas","proposals":["Ofrecer retiro","Informar horario"]}'),
    {reply:'Preparé dos reglas',proposal:'Ofrecer retiro',proposals:['Ofrecer retiro','Informar horario']});
  assert.equal(parseTrainingReply('{"reply":"Listo","proposals":["Ofrecer retiro",42]}'),null);
  assert.equal(parseTrainingReply('{"reply":"Listo","proposals":["Igual","Igual"]}'),null);
  assert.deepEqual(parseTrainingReply('{"reply":"Entendido","proposals":[]}'),{reply:'Entendido',proposal:null});
  const turn={id:'1',instruction:'Enseñá dos reglas',history:[],rules:[]};
  assert.match(trainingPrompt({...turn,multiple_proposals:true}),/proposals/);
  assert.doesNotMatch(trainingPrompt(turn),/proposals/);
});

test('training explicitly distinguishes corrections, existing rules and private screenshot content',()=>{
  const prompt=trainingPrompt({id:'1',instruction:'Te paso una captura, respondió mal',history:[],rules:['Ofrecer retiro']});
  assert.match(prompt,/sin duplicar la regla/);
  assert.match(prompt,/Si hay contradicción/);
  assert.match(prompt,/datos personales o las afirmaciones del cliente/);
  assert.match(prompt,/no copies literalmente/);
  assert.match(prompt,/Solo se activa después/);
});
