// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
const mocks=vi.hoisted(()=>({read:vi.fn()}));
vi.mock('../../lib/teachingAttachment',()=>({readTeachingAttachment:mocks.read}));
vi.mock('../../lib/teachingMedia',()=>({teachingMediaFormat:()=>null,readTeachingMedia:vi.fn()}));
import TeachingInputTools from './TeachingInputTools';

it('routes pasted screenshots to extraction and preserves normal text paste; only includes reviewed text on request',async()=>{
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
  const host=document.createElement('div');document.body.append(host);
  const root=createRoot(host);const onApply=vi.fn(()=>true);
  mocks.read.mockResolvedValue({text:'Respuesta incorrecta',notice:'Revisar'});
  try {
    await act(async()=>root.render(<form><textarea aria-label="Mensaje"/><TeachingInputTools onApply={onApply}/></form>));
    const target=host.querySelector('textarea')!;
    function paste(files:File[]){
      const event=new Event('paste',{bubbles:true,cancelable:true});
      Object.defineProperty(event,'clipboardData',{value:{files}});
      target.dispatchEvent(event);return event;
    }
    const textPaste=paste([]);expect(textPaste.defaultPrevented).toBe(false);
    expect(mocks.read).not.toHaveBeenCalled();
    const file=new File(['image'],'image.png',{type:'image/png'});
    await act(async()=>{expect(paste([file]).defaultPrevented).toBe(true);});
    expect(mocks.read).toHaveBeenCalledWith(file,expect.any(AbortSignal));
    expect(onApply).not.toHaveBeenCalled();
    const apply=Array.from(host.querySelectorAll('button')).find(b=>b.textContent==='Incorporar al mensaje')!;
    await act(async()=>apply.click());expect(onApply).toHaveBeenCalledWith('Respuesta incorrecta');
  } finally {act(()=>root.unmount());host.remove();vi.unstubAllGlobals();vi.clearAllMocks();}
});
