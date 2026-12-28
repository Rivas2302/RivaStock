const MAX_BYTES=16*1024*1024;

export async function readTeachingMediaBytes(url:string,endpoint:string,fetcher:typeof fetch=fetch):Promise<Buffer>{
  const target=new URL(url), origin=new URL(endpoint).origin;
  if(target.origin!==origin || !target.pathname.startsWith('/storage/v1/object/sign/ai-teaching-media/')
    || target.username || target.password)throw new Error('Archivo privado inválido.');
  const response=await fetcher(target,{signal:AbortSignal.timeout(60_000),redirect:'error'});
  if(!response.ok || Number(response.headers.get('content-length')??0)>MAX_BYTES || !response.body)
    throw new Error('Archivo privado no disponible.');
  const reader=response.body.getReader(),chunks:Buffer[]=[];
  let size=0;
  try{
    for(;;){
      const {done,value}=await reader.read();
      if(done)break;
      size+=value.byteLength;
      if(size>MAX_BYTES){await reader.cancel();throw new Error('Archivo demasiado grande.');}
      chunks.push(Buffer.from(value));
    }
  }finally{reader.releaseLock();}
  if(!size)throw new Error('Archivo vacío.');
  return Buffer.concat(chunks,size);
}
