import { afterEach, describe, expect, it, vi } from 'vitest';
import { createVoiceRecorder, muxOpus, recordingFile } from './mediaRecorder';

afterEach(()=>vi.unstubAllGlobals());

describe('voice recording quality',()=>{
  it('requests a high bitrate for supported formats',()=>{
    const calls:MediaRecorderOptions[]=[];
    class Recorder {
      static isTypeSupported(type:string) { return type.includes('webm'); }
      constructor(_stream:MediaStream,options:MediaRecorderOptions) { calls.push(options); }
    }
    vi.stubGlobal('MediaRecorder',Recorder);
    createVoiceRecorder({} as MediaStream);
    expect(calls).toEqual([{mimeType:'audio/webm;codecs=opus',audioBitsPerSecond:128000}]);
  });
  it('falls back when a browser rejects explicit encoding options',()=>{
    const calls:Array<MediaRecorderOptions|undefined>=[];
    class Recorder {
      static isTypeSupported() { return true; }
      constructor(_stream:MediaStream,options?:MediaRecorderOptions) {
        calls.push(options); if(options) throw new Error('unsupported');
      }
    }
    vi.stubGlobal('MediaRecorder',Recorder);
    createVoiceRecorder({} as MediaStream);
    expect(calls).toHaveLength(2);expect(calls[1]).toBeUndefined();
  });
  it('writes the final Opus granule with the encoder delay and sample count',async()=>{
    const head=new Uint8Array(19);head.set(new TextEncoder().encode('OpusHead'));head[8]=1;head[9]=1;
    new DataView(head.buffer).setUint16(10,312,true);
    const packets=Array.from({length:4},()=>({data:new Uint8Array([0xf8,0xff,0xfe]),duration:20000}));
    const bytes=new Uint8Array(await muxOpus(packets,2880,head).arrayBuffer());
    const view=new DataView(bytes.buffer);let offset=0,last=0,flags=0,pages=0;
    while(offset<bytes.length) {
      expect(new TextDecoder().decode(bytes.slice(offset,offset+4))).toBe('OggS');
      flags=bytes[offset+5];last=view.getUint32(offset+6,true);
      const count=bytes[offset+26];let size=0;
      for(let i=0;i<count;i++) size+=bytes[offset+27+i];
      offset+=27+count+size;pages++;
    }
    expect(pages).toBe(6);expect(flags).toBe(4);expect(last).toBe(3192);
  });
  it('rejects an empty recording before conversion',async()=>{
    await expect(recordingFile(new Blob([]),true)).rejects.toThrow('grabación quedó vacía');
  });
});
