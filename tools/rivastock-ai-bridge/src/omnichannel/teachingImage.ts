import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {readTeachingMediaBytes} from './teachingMedia.ts';
export function imageExtension(bytes:Buffer):'png'|'jpg'|'webp'{
  if(bytes.length>10*1024*1024)throw new Error('Imagen demasiado grande.');
  if(bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))return 'png';
  if(bytes[0]===255&&bytes[1]===216&&bytes[2]===255)return 'jpg';
  if(bytes.subarray(0,4).toString()==='RIFF'&&bytes.subarray(8,12).toString()==='WEBP')return 'webp';
  throw new Error('Imagen inválida.');
}
export async function withTeachingImage<T>(url:string,endpoint:string,fetcher:typeof fetch,work:(images:Array<{id:string;path:string}>)=>Promise<T>):Promise<T>{
  const bytes=await readTeachingMediaBytes(url,endpoint,fetcher);
  const ext=imageExtension(bytes);
  const dir=await mkdtemp(join(tmpdir(),'rivastock-training-image-'));
  try{
    const path=join(dir,'capture.'+ext);
    await writeFile(path,bytes,{mode:0o600,flag:'wx'});
    return await work([{id:'training-capture',path}]);
  }finally{
    await rm(dir,{recursive:true,force:true});
  }
}
