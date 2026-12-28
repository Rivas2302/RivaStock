import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { prepareModelCache } from '../knowledge/embed.ts';

const require=createRequire(import.meta.url);
const VISION='HuggingFaceTB/SmolVLM-256M-Instruct';
const SPEECH='Xenova/whisper-tiny';
const MAX_INPUT=16*1024*1024;
type Speech=(audio:Float32Array, options:Record<string,unknown>)=>Promise<{text:string} | Array<{text:string}>>;
type VisionProcessor=((text:string,images:unknown[],options:Record<string,unknown>)=>Promise<Record<string,unknown>>) & {
  apply_chat_template:(messages:unknown[],options:Record<string,unknown>)=>string;
  batch_decode:(tokens:unknown,options:Record<string,unknown>)=>string[];
};
type VisionModel={generate:(options:Record<string,unknown>)=>Promise<{slice:(...dims:unknown[])=>unknown}>};
let speech:Promise<Speech>|null=null;
let vision:Promise<{processor:VisionProcessor;model:VisionModel}>|null=null;
let serial:Promise<unknown>=Promise.resolve();
function ffmpegPath():string {
  const path=require('ffmpeg-static') as unknown;
  if (typeof path!=='string' || !path) throw new Error('Media decoder unavailable');
  return path;
}
function runDecoder(input:Buffer,args:string[],maxOutput:number):Promise<Buffer> {
  return new Promise((resolve,reject)=>{
    const child=spawn(ffmpegPath(),['-hide_banner','-loglevel','error','-nostdin','-max_alloc','67108864',
      '-threads','1','-max_pixels','16777216','-protocol_whitelist','pipe','-probesize','5000000','-analyzeduration','5000000','-i','pipe:0',...args,'pipe:1'],
      {windowsHide:true,stdio:['pipe','pipe','pipe']});
    const chunks:Buffer[]=[]; let size=0, settled=false;
    const finish=(error?:Error)=>{if(settled)return;settled=true;clearTimeout(timer);
      if(error){child.kill();reject(error);}else resolve(Buffer.concat(chunks));};
    const timer=setTimeout(()=>finish(new Error('Media decoder timeout')),30000);
    child.on('error',()=>finish(new Error('Media decoder unavailable')));
    child.stdout.on('data',(chunk:Buffer)=>{size+=chunk.length;if(size>maxOutput)finish(new Error('Decoded media too large'));else chunks.push(chunk);});
    child.stderr.on('data',()=>undefined);
    child.stdin.on('error',()=>undefined);
    child.on('close',code=>finish(code===0 ? undefined : new Error('Media could not be decoded')));
    child.stdin.end(input);
  });
}
function getSpeech():Promise<Speech> {
  if(!speech) {
    speech=(async()=>{
    const {pipeline}=await import('@huggingface/transformers');
    const make=pipeline as unknown as (task:string,model:string,options:object)=>Promise<Speech>;
    return await make('automatic-speech-recognition',SPEECH,{dtype:'q8',device:'cpu'});
    })().catch(e=>{speech=null;throw e;});
  }
  return speech;
}
function getVision() {
  if(!vision) vision=(async()=>{
    const {AutoProcessor,AutoModelForVision2Seq}=await import('@huggingface/transformers');
    const processor=await AutoProcessor.from_pretrained(VISION) as unknown as VisionProcessor;
    const model=await AutoModelForVision2Seq.from_pretrained(VISION,{
      dtype:{embed_tokens:'q8',vision_encoder:'q4',decoder_model_merged:'q4'},device:'cpu',
    }) as unknown as VisionModel;
    return {processor,model};
  })().catch(e=>{vision=null;throw e;});
  return vision;
}
async function getSharp() { return (await import('sharp')).default; }
async function describe(input:Buffer):Promise<string> {
  const sharp=await getSharp();
  const {RawImage}=await import('@huggingface/transformers');
  const resized=await sharp(input,{limitInputPixels:16000000,animated:false}).rotate()
    .resize(512,512,{fit:'inside',withoutEnlargement:true}).jpeg().toBuffer();
  const image=await RawImage.fromBlob(new Blob([new Uint8Array(resized)]));
  const {processor,model}=await getVision();
  const messages=[{role:'user',content:[{type:'image'},{type:'text',
    text:'Describí brevemente el objeto visible en español. Indicá tipo de producto y características claras. Si no se distingue, decilo. No inventes marcas ni modelos.'}]}];
  const prompt=processor.apply_chat_template(messages,{add_generation_prompt:true});
  const inputs=await processor(prompt,[image],{do_image_splitting:false});
  const ids=inputs.input_ids as {dims:number[]};
  const generated=await model.generate({...inputs,max_new_tokens:48,do_sample:false});
  return (processor.batch_decode(generated.slice(null,[ids.dims[1],null]),{skip_special_tokens:true})[0] ?? '').trim().slice(0,300);
}
async function transcribe(input:Buffer):Promise<string> {
  const raw=await runDecoder(input,['-map','0:a:0','-t','30','-ac','1','-ar','16000','-f','f32le'],16000*4*31);
  if(!raw.length || raw.length%4) return '';
  const samples=new Float32Array(raw.length/4);
  for(let i=0;i<samples.length;i++) samples[i]=raw.readFloatLE(i*4);
  const result=await (await getSpeech())(samples,{language:'spanish',task:'transcribe',max_new_tokens:128});
  return (Array.isArray(result) ? result[0]?.text : result.text)?.trim().slice(0,900) ?? '';
}
function jpegFrames(data:Buffer):Buffer[] {
  const frames:Buffer[]=[]; let start=-1;
  for(let i=0;i<data.length-1;i++) {
    if(start<0 && data[i]===0xff && data[i+1]===0xd8) {start=i;i++;}
    else if(start>=0 && data[i]===0xff && data[i+1]===0xd9) {frames.push(data.subarray(start,i+2));start=-1;i++;if(frames.length>=3)break;}
  }
  return frames;
}
export async function warmMedia():Promise<void> {
  // Check the installed decoder and both models before advertising support.
  const wav=Buffer.alloc(44+32000);
  wav.write('RIFF',0);wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8);wav.writeUInt32LE(16,16);
  wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(16000,24);wav.writeUInt32LE(32000,28);
  wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(32000,40);
  await runDecoder(wav,['-map','0:a:0','-f','f32le'],100000);
  await prepareModelCache();
  await getSpeech(); await getVision();
  const sharp=await getSharp();
  const sample=await sharp({create:{width:64,height:64,channels:3,background:'#ffffff'}}).png().toBuffer();
  if (!(await describe(sample))) throw new Error('Vision self-test failed');
  await transcribe(wav);
}
export function analyzeMedia(kind:string,input:Buffer):Promise<string> {
  const work=async()=>{
    if(!input.length || input.length>MAX_INPUT) throw new Error('Invalid media size');
    if(kind==='audio') { const text=await transcribe(input); return text ? 'Audio: '+text : ''; }
    if(kind==='image' || kind==='sticker') {const text=await describe(input); return text ? 'Imagen, descripción aproximada: '+text : '';}
    if(kind==='video') {
      const parts:string[]=[];
      try {
        const data=await runDecoder(input,['-map','0:v:0','-vf','fps=1/5:start_time=0,scale=512:512:force_original_aspect_ratio=decrease',
          '-frames:v','3','-f','image2pipe','-vcodec','mjpeg'],4*1024*1024);
        for(const frame of jpegFrames(data)) {const text=await describe(frame);if(text)parts.push('Fotograma: '+text);}
      } catch { /* Some videos have no decodable frames. */ }
      try {const text=await transcribe(input);if(text)parts.push('Audio del video: '+text);} catch { /* Video may be silent. */ }
      return parts.join('\n').slice(0,1200);
    }
    return '';
  };
  const result=serial.then(work,work);
  serial=result.catch(()=>undefined);
  return result;
}
