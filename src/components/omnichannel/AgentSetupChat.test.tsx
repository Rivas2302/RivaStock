// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import AgentSetupChat from './AgentSetupChat';

let root:Root;
let element:HTMLDivElement;
beforeEach(()=>{
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
  element=document.createElement('div');document.body.append(element);root=createRoot(element);
});
afterEach(()=>{act(()=>root.unmount());element.remove();vi.unstubAllGlobals();});

it('guía una conversación y prepara el formulario sin guardar ni conceder permisos',()=>{
  const prepare=vi.fn(()=>true);
  act(()=>root.render(<AgentSetupChat onPrepare={prepare}/>));
  function answer(value:string) {
    const input=element.querySelector('input')!;
    act(()=>{
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(input,value);
      input.dispatchEvent(new Event('input',{bubbles:true}));
    });
    act(()=>element.querySelector('form')!.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
  }
  answer('Ventas Norte');answer('Comparar productos');
  const click=(label:string)=>act(()=>Array.from(element.querySelectorAll('button')).find(b=>b.textContent===label)!.click());
  click('Ventas');expect(prepare).not.toHaveBeenCalled();
  click('Llevar al formulario');
  expect(prepare).toHaveBeenCalledWith({name:'Ventas Norte',goal:'Comparar productos',destination:'ventas'});
});
