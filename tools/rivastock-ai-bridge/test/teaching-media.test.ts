import test from 'node:test';
import assert from 'node:assert/strict';
import {readTeachingMediaBytes} from '../src/omnichannel/teachingMedia.ts';

const endpoint='https://example.supabase.co/functions/v1/omni-worker';
const url='https://example.supabase.co/storage/v1/object/sign/ai-teaching-media/owner/job/input?token=test';
test('private media accepts bounded bytes from the configured storage origin',async()=>{
 const result=await readTeachingMediaBytes(url,endpoint,async()=>new Response(new Uint8Array([1,2,3])));
 assert.deepEqual([...result],[1,2,3]);
});
test('private media rejects external URLs, redirects, empty and oversized files',async()=>{
 let called=false;
 await assert.rejects(readTeachingMediaBytes('https://other.example/storage/v1/object/sign/ai-teaching-media/x',endpoint,
   async()=>{called=true;return new Response('x');}));
 assert.equal(called,false);
 await assert.rejects(readTeachingMediaBytes(url,endpoint,async()=>new Response('')));
 await assert.rejects(readTeachingMediaBytes(url,endpoint,async()=>new Response('x',{headers:{'content-length':'16777217'}})));
});
