// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { zipSync, strToU8 } from 'fflate';
import { readTeachingAttachment, validateTeachingFile } from './teachingAttachment';

function file(name:string,bytes:Uint8Array):File {
  return {name,size:bytes.length,arrayBuffer:async()=>new Uint8Array(bytes).buffer} as File;
}
describe('teaching attachments',()=>{
  it('rejects mismatched signatures and unsupported files',()=>{
    expect(()=>validateTeachingFile('f.pdf',new Uint8Array([1,2,3]))).toThrow();
    expect(()=>validateTeachingFile('f.docm',new Uint8Array([80,75,3,4]))).toThrow();
    expect(validateTeachingFile('f.png',new Uint8Array([137,80,78,71]))).toBe('image');
  });
  it('extracts Word paragraphs without executing embedded content',async()=>{
    const xml='<w:document xmlns:w="urn:word"><w:body><w:p><w:r><w:t>Regla</w:t></w:r></w:p><w:p><w:r><w:t>Ejemplo</w:t></w:r></w:p></w:body></w:document>';
    const zip=zipSync({'word/document.xml':strToU8(xml),'word/vbaProject.bin':strToU8('ignored')});
    expect((await readTeachingAttachment(file('regla.docx',zip),new AbortController().signal)).text).toBe('Regla\nEjemplo');
  });
  it('rejects XML declarations with entities and cancelled reads',async()=>{
    const zip=zipSync({'word/document.xml':strToU8('<!DOCTYPE x [<!ENTITY a "b">]><x/>')});
    await expect(readTeachingAttachment(file('f.docx',zip),new AbortController().signal)).rejects.toThrow();
    const c=new AbortController();c.abort();
    await expect(readTeachingAttachment(file('f.txt',strToU8('texto')),c.signal)).rejects.toThrow();
  });
});
