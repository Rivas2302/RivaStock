import test from 'node:test';
import {semanticTestProvider} from './semantic-test-provider.ts';
import assert from 'node:assert/strict';
import {readFile,access} from 'node:fs/promises';
import {withTeachingImage} from '../src/omnichannel/teachingImage.ts';
import {contextualQuestion,boundedRetrieval} from '../src/omnichannel/context.ts';
import {trainingPrompt} from '../src/omnichannel/training.ts';
import {buildAgentPrompt} from '../src/omnichannel/generate.ts';

test('passes original pixels to the model and deletes the temporary image on success and failure',async()=>{
 const bytes=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jg1sAAAAASUVORK5CYII=','base64');
 const url='https://test.supabase.co/storage/v1/object/sign/ai-teaching-media/owner/id/input?token=test';
 const endpoint='https://test.supabase.co/functions/v1/omni-worker';
 const fetcher:typeof fetch=async()=>new Response(new Uint8Array(bytes));
 let path='';
 const result=await withTeachingImage(url,endpoint,fetcher,async(images)=>{
   assert.equal(images.length,1);path=images[0].path;
   assert.deepEqual(await readFile(path),bytes);return 'vision reply';
 });
 assert.equal(result,'vision reply');await assert.rejects(access(path));
 await assert.rejects(withTeachingImage(url,endpoint,fetcher,async(images)=>{path=images[0].path;throw new Error('model failed');}),/model failed/);
 await assert.rejects(access(path));
 await assert.rejects(withTeachingImage('https://elsewhere.test/image',endpoint,fetcher,async()=>''),/inválido/);
});
test('later fragments and implicit follow-ups retain product context, not unrelated old products',()=>{
 const history=[{role:'customer' as const,text:'Me interesan los marcadores Sharpie'},{role:'assistant' as const,text:'¿Querés comprarlos?'}];
 assert.match(contextualQuestion('Me lo podrías mandar?',history),/Sharpie/);
 assert.match(contextualQuestion('Podrías fijarte si tenés disponible ahora?',history),/Sharpie/);
 assert.equal(contextualQuestion('¿Tenés auriculares Bluetooth?',history),'¿Tenés auriculares Bluetooth?');
 const question='Busco auriculares\n'+('x'.repeat(200)+'\n').repeat(10)+'Mi presupuesto es $30000';
 const retrieval=boundedRetrieval(question);
 assert.match(retrieval,/Busco auriculares/); assert.match(retrieval,/presupuesto es/);assert.ok(retrieval.length<=1500);
 const prompt=buildAgentPrompt({question,sources:[],products:[],history,model:'codex-luna'});
 assert.match(prompt,/Busco auriculares/);assert.match(prompt,/presupuesto es/);
 assert.match(trainingPrompt({id:'x',instruction:'analizá',history:[],rules:[],image_url:'https://example.test/secret'}),/imagen original/);
});

import {runOmnichannelLoop} from '../src/omnichannel/loop.ts';
import {setTimeout as wait} from 'node:timers/promises';

test('training sends the original image and instruction in a single Codex invocation',async()=>{
 const bytes=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jg1sAAAAASUVORK5CYII=','base64');
 const endpoint='https://test.supabase.co/functions/v1/omni-worker';
 const image_url='https://test.supabase.co/storage/v1/object/sign/ai-teaching-media/owner/id/input?token=test';
 let pending=true,completed=false,path='',calls=0;
 const transport:typeof fetch=async(url,init)=>{
   if(String(url)===image_url)return new Response(new Uint8Array(bytes));
   const body=JSON.parse(String(init?.body));let data:unknown=null;
   if(body.action==='media_config')data={enabled:false};
   if(body.action==='training_claim'&&pending){
     assert.equal(body.vision_protocol,1);pending=false;
     data={id:'vision',instruction:'Detectá por qué respondió mal',history:[],rules:[],image_url};
   }
   if(body.action==='training_complete'){assert.equal(body.vision_protocol,1);completed=true;data={ok:true};}
   if(body.action==='training_fail')throw new Error('Unexpected failure');
   return Response.json({data});
 };
 const deadline=Date.now()+5000;
 await runOmnichannelLoop({endpoint,token:'test',workerId:'test',canProcess:()=>true,
   isStopping:()=>completed||Date.now()>deadline,log:()=>undefined,
   runtime:{fetch:transport,embedQuery:async()=>[],wait:()=>wait(5)},
   generateCodex:async({prompt,images})=>{
     calls++;assert.match(prompt,/respondió mal/);assert.equal(images?.length,1);
     path=images![0].path;assert.deepEqual(await readFile(path),bytes);
     return JSON.stringify({reply:'Detecté el problema',proposal:null});
   },
 });
 assert.equal(calls,1);assert.equal(completed,true);await assert.rejects(access(path));
});
test('a superseded response is aborted and not published when another message arrives',async()=>{
 let pending=true,aborted=false;
 const actions:string[]=[];
 const transport:typeof fetch=async(_url,init)=>{
   const body=JSON.parse(String(init?.body));actions.push(body.action);let data:unknown=null;
   if(body.action==='claim'&&pending){pending=false;data={id:'stale',question:'Hola',model:'codex-luna',history:[]};}
   if(body.action==='media_config')data={enabled:false};
   if(body.action==='context')data={sources:[],products:[],semantic_plan:body.semantic_plan};
   if(body.action==='semantic_scope')data={ok:true};
   if(body.action==='turn_current')data={current:false};
   return Response.json({data});
 };
 const deadline=Date.now()+7000;
 await runOmnichannelLoop({endpoint:'https://test.invalid',token:'test',workerId:'test',canProcess:()=>true,
   isStopping:()=>aborted||Date.now()>deadline,log:()=>undefined,
   runtime:{fetch:transport,embedQuery:async()=>[],wait:()=>wait(5)},
   generateCodex:semanticTestProvider(async({signal})=>{
     await wait(6000,undefined,{signal}).catch(error=>{aborted=true;throw error;});
     return 'respuesta vieja';
   }),
 });
 assert.equal(aborted,true);assert.ok(actions.includes('turn_current'));
 assert.ok(!actions.includes('complete'));assert.ok(!actions.includes('fail'));
});
