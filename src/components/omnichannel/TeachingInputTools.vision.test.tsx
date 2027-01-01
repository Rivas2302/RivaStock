// @vitest-environment jsdom
import {act} from 'react';
import {createRoot} from 'react-dom/client';
import {expect,it,vi} from 'vitest';
const mocks=vi.hoisted(()=>({ocr:vi.fn(),validate:vi.fn()}));
vi.mock('../../lib/teachingAttachment',()=>({readTeachingAttachment:mocks.ocr}));
vi.mock('../../lib/teachingMedia',()=>({teachingMediaFormat:()=>undefined,readTeachingMedia:vi.fn()}));
vi.mock('../../lib/teachingImage',()=>({isTeachingImage:(file:File)=>file.type==='image/png',teachingImageMime:mocks.validate}));
import TeachingInputTools from './TeachingInputTools';

it('pasting a screenshot hands the original file to the image composer without OCR',async()=>{
 vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
 const container=document.createElement('div');document.body.append(container);
 const root=createRoot(container);
 const onImage=vi.fn(),onApply=vi.fn();
 const file=new File([new Uint8Array([137,80,78,71])],'capture.png',{type:'image/png'});
 mocks.validate.mockResolvedValue('image/png');
 try{
   await act(async()=>root.render(<form><TeachingInputTools onApply={onApply} onImage={onImage}/></form>));
   const paste=new Event('paste',{bubbles:true,cancelable:true});
   Object.defineProperty(paste,'clipboardData',{value:{files:[file]}});
   await act(async()=>container.querySelector('form')!.dispatchEvent(paste));
   expect(paste.defaultPrevented).toBe(true);
   expect(onImage).toHaveBeenCalledWith(file);
   expect(mocks.ocr).not.toHaveBeenCalled();
   expect(onApply).not.toHaveBeenCalled();
   expect(container.textContent).not.toContain('Incorporar al mensaje');
 }finally{await act(async()=>root.unmount());container.remove();vi.unstubAllGlobals();}
});
