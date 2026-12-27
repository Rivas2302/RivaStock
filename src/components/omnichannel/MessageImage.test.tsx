// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import MessageImage from './MessageImage';

const mocks=vi.hoisted(()=>({load:vi.fn()}));
vi.mock('../../lib/omnichannel/api',()=>({loadMedia:mocks.load}));
let root:Root, host:HTMLDivElement;
let intersect:()=>void;
const revoke=vi.fn();
const show=Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype,'showModal');
const close=Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype,'close');

beforeEach(()=>{
  (globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT:boolean}).IS_REACT_ACT_ENVIRONMENT=true;
  Object.defineProperty(HTMLDialogElement.prototype,'showModal',{configurable:true,value:function(this:HTMLDialogElement){this.open=true;}});
  Object.defineProperty(HTMLDialogElement.prototype,'close',{configurable:true,value:function(this:HTMLDialogElement){this.open=false;}});
  const OriginalURL=URL;
  vi.stubGlobal('URL',class extends OriginalURL {
    static createObjectURL=()=> 'blob:preview';
    static revokeObjectURL=revoke;
  });
  vi.stubGlobal('IntersectionObserver',class {
    constructor(cb:IntersectionObserverCallback) { intersect=()=>cb([{isIntersecting:true} as IntersectionObserverEntry],this as unknown as IntersectionObserver); }
    observe() {} disconnect() {}
  });
  mocks.load.mockReset().mockResolvedValue(new Blob(['image'],{type:'image/jpeg'}));
  revoke.mockClear();
  host=document.createElement('div'); document.body.append(host); root=createRoot(host);
});
afterEach(async()=>{
  await act(async()=>root.unmount()); host.remove();
  if (show) Object.defineProperty(HTMLDialogElement.prototype,'showModal',show); else Reflect.deleteProperty(HTMLDialogElement.prototype,'showModal');
  if (close) Object.defineProperty(HTMLDialogElement.prototype,'close',close); else Reflect.deleteProperty(HTMLDialogElement.prototype,'close');
  vi.unstubAllGlobals();
});
describe('visor de imágenes',()=>{
  it('carga la vista previa al entrar en pantalla y permite ampliar y cerrar',async()=>{
    await act(async()=>root.render(<MessageImage messageId="m1" index={0}/>));
    expect(mocks.load).not.toHaveBeenCalled();
    await act(async()=>intersect());
    const trigger=host.querySelector<HTMLButtonElement>('[aria-label="Ampliar imagen"]')!;
    expect(trigger.querySelector('img')?.getAttribute('src')).toBe('blob:preview');
    trigger.focus();
    await act(async()=>trigger.click());
    const dialog=document.querySelector<HTMLDialogElement>('dialog[open]')!;
    expect(dialog).toBeTruthy();
    await act(async()=>dialog.querySelector<HTMLButtonElement>('[aria-label="Acercar"]')!.click());
    expect(dialog.textContent).toContain('125%');
    await act(async()=>dialog.dispatchEvent(new Event('cancel',{cancelable:true})));
    expect(document.querySelector('dialog[open]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
  it('permite reintentar una imagen que falló',async()=>{
    mocks.load.mockRejectedValueOnce(new Error('unavailable'));
    await act(async()=>root.render(<MessageImage messageId="m2" index={1}/>));
    await act(async()=>intersect());
    const retry=host.querySelector<HTMLButtonElement>('.omni-image-retry')!;
    expect(retry).toBeTruthy();
    await act(async()=>retry.click());
    expect(host.querySelector('[aria-label="Ampliar imagen"]')).toBeTruthy();
    expect(mocks.load).toHaveBeenCalledTimes(2);
  });
});
