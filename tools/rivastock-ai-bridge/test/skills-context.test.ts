import test from 'node:test';
import assert from 'node:assert/strict';
import { buildAgentPrompt } from '../src/omnichannel/generate.ts';
import { answerTurn } from '../src/omnichannel/answerTurn.ts';

const skill={document_id:'d',version_id:'v',revision:'r',title:'Garantía',description:'Revisar comprobante',
  steps:'Pedí el comprobante antes de derivar.'};
test('authorized procedures are included whole and cannot grant tools',()=>{
 const prompt=buildAgentPrompt({question:'Garantía',sources:[],products:[],skills:[skill],model:'codex-luna'});
 assert.match(prompt,/Pedí el comprobante antes de derivar/);
 assert.match(prompt,/nunca habilitan herramientas/);
});
test('a skill prevents the deterministic shortcut',async()=>{
 let called=0;
 const result=await answerTurn({question:'Garantía',retrievalQuestion:'Garantía',history:[],sources:[],products:[],
   skills:[skill],model:'codex-luna',generateCodex:async()=>{called++;return '¿Tenés el comprobante?';}});
 assert.equal(called,1);assert.equal(result,'¿Tenés el comprobante?');
});
test('procedures over budget block rather than silently cutting steps',()=>{
 assert.throws(()=>buildAgentPrompt({question:'Garantía',sources:[],products:[],
   skills:Array.from({length:3},()=>({...skill,steps:'x'.repeat(12000)})),
   rules:Array.from({length:35},()=> 'y'.repeat(1200)),model:'codex-luna'}),/presupuesto/);
});
