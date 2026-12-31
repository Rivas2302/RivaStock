import { detectFormat } from './knowledge/files';

export type TeachingExtraction={text:string;notice:string};
const MAX_BYTES=10*1024*1024;
const MAX_TEXT=50_000;

export function validateTeachingFile(name:string,bytes:Uint8Array): 'pdf'|'docx'|'image'|'txt'|'md' {
  const format=detectFormat({name,type:''});
  if (!format || format==='editor' || !bytes.length || bytes.length>MAX_BYTES) throw new Error('Archivo no compatible o superior a 10 MB.');
  const matches=(signature:number[])=>signature.every((v,i)=>bytes[i]===v);
  if (format==='pdf' && !matches([0x25,0x50,0x44,0x46])) throw new Error('El archivo no es un PDF válido.');
  if (format==='docx' && !matches([0x50,0x4b,0x03,0x04])) throw new Error('El archivo no es un Word válido.');
  if (format==='image' && !matches([0x89,0x50,0x4e,0x47]) && !matches([0xff,0xd8,0xff])
    && !(matches([0x52,0x49,0x46,0x46]) && String.fromCharCode(...bytes.slice(8,12))==='WEBP'))
    throw new Error('La imagen no es válida.');
  return format;
}

export async function readTeachingAttachment(file:File,signal:AbortSignal):Promise<TeachingExtraction> {
  if(file.size>MAX_BYTES) throw new Error('El archivo supera los 10 MB.');
  const bytes=new Uint8Array(await file.arrayBuffer());
  signal.throwIfAborted();
  const format=validateTeachingFile(file.name,bytes);
  let text='',notice='';
  if(format==='txt'||format==='md') text=new TextDecoder().decode(bytes);
  else if(format==='docx') {
    const {unzipSync,strFromU8}=await import('fflate');
    const content=unzipSync(bytes,{filter:f=>f.name==='word/document.xml' && f.originalSize<=2_000_000});
    const xml=content['word/document.xml'] && strFromU8(content['word/document.xml']);
    if(!xml || /<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error('No se pudo leer el documento Word.');
    const doc=new DOMParser().parseFromString(xml,'application/xml');
    if(doc.getElementsByTagName('parsererror').length) throw new Error('El documento Word está dañado.');
    text=Array.from(doc.getElementsByTagName('w:p')).map(p=>
      Array.from(p.getElementsByTagName('w:t')).map(t=>t.textContent??'').join('')).join('\n');
  } else if(format==='pdf') {
    const pdf=await import('pdfjs-dist');
    const worker=await import('pdfjs-dist/build/pdf.worker.min.mjs?url');
    pdf.GlobalWorkerOptions.workerSrc=worker.default;
    const task=pdf.getDocument({data:bytes,isEvalSupported:false,disableFontFace:true});
    const abort=()=>{void task.destroy();};
    signal.addEventListener('abort',abort,{once:true});
    try {
      const doc=await task.promise;
      const pages:string[]=[];
      for(let i=1;i<=Math.min(doc.numPages,30);i++){
        signal.throwIfAborted();
        const page=await doc.getPage(i);
        const content=await page.getTextContent();
        pages.push(content.items.map(item=>'str' in item?item.str:'').join(' '));
      }
      text=pages.join('\n\n');
      notice=doc.numPages>30?'Se leyeron las primeras 30 páginas.':'Extracción de texto del PDF. Las páginas escaneadas pueden quedar sin texto.';
    } finally {signal.removeEventListener('abort',abort);await task.destroy();}
  } else {
    const {createSupplierPhotoOcrWorker}=await import('./supplierPrivacy');
    const worker=await createSupplierPhotoOcrWorker();
    const abort=()=>{void worker.terminate();};
    signal.addEventListener('abort',abort,{once:true});
    try {signal.throwIfAborted();text=(await worker.recognize(file)).data.text;notice='Texto reconocido por OCR. Revisá los datos antes de usarlo.';}
    finally{signal.removeEventListener('abort',abort);await worker.terminate();}
  }
  signal.throwIfAborted();
  text=text.trim();
  if(!text) throw new Error('No se encontró texto. Podés escribirlo manualmente.');
  if(text.length>MAX_TEXT){text=text.slice(0,MAX_TEXT);notice+=' Se muestran los primeros 50.000 caracteres.';}
  return {text,notice};
}
