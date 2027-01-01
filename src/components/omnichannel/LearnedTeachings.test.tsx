// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mocks=vi.hoisted(()=>({rpc:vi.fn()}));
vi.mock('../../lib/omnichannel/api',()=>({rpc:mocks.rpc}));
import LearnedTeachings from './LearnedTeachings';

let root:Root;
let element:HTMLDivElement;
const teaching={id:'version',proposal:'Ofrecer retiro',status:'approved',expires_at:null};
const button=(label:string)=>[...element.querySelectorAll('button')].find(b=>b.textContent?.trim()===label)!;
const setValue=(input:HTMLInputElement|HTMLTextAreaElement,value:string)=>{
  const proto=input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto,'value')!.set!.call(input,value);
  input.dispatchEvent(new Event('input',{bubbles:true}));
  input.dispatchEvent(new Event('change',{bubbles:true}));
};
beforeEach(async()=>{
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
  element=document.createElement('div');document.body.appendChild(element);root=createRoot(element);
  mocks.rpc.mockImplementation(async(name:string,args?:{p_action?:string})=>{
    if(name==='omni_training_manage' && args?.p_action==='list')return [teaching];
    if(name==='ai_teaching_assignment_manage' && args?.p_action==='list')return [{teaching_id:'root',version_id:'version',destination:'atencion'}];
    if(name==='ai_unified_attention_manage')return 'enabled';
    return {};
  });
  await act(async()=>root.render(<MemoryRouter><LearnedTeachings/></MemoryRouter>));
});
afterEach(()=>{
  act(()=>root.unmount());element.remove();vi.unstubAllGlobals();vi.clearAllMocks();
});

it('creates a proposed correction from the active teaching',async()=>{
  await act(async()=>button('Editar').click());
  const input=element.querySelector<HTMLTextAreaElement>('textarea[id$="-content"]')!;
  expect(input.value).toBe('Ofrecer retiro');
  await act(async()=>setValue(input,'Ofrecer retiro en el local'));
  await act(async()=>button('Guardar propuesta').click());
  expect(mocks.rpc).toHaveBeenCalledWith('ai_teaching_management',{
    p_action:'draft',p_version:'version',p_expected_content:'Ofrecer retiro',p_content:'Ofrecer retiro en el local',
  });
  expect(element.textContent).toContain('Propuesta guardada');
});

it('requires confirmation before removing a teaching',async()=>{
  await act(async()=>button('Eliminar de vigentes').click());
  expect(element.querySelector('[role="alertdialog"]')).toBeTruthy();
  expect(mocks.rpc).not.toHaveBeenCalledWith('omni_training_manage',{p_action:'archive',p_id:'version'});
  await act(async()=>button('Confirmar eliminación').click());
  expect(mocks.rpc).toHaveBeenCalledWith('omni_training_manage',{p_action:'archive',p_id:'version'});
});

it('shows expiry settings and preserves the active destination controls',async()=>{
  expect((element.querySelector('input[type="checkbox"]') as HTMLInputElement).checked).toBe(true);
  await act(async()=>button('Configurar').click());
  expect(element.querySelector('input[type="datetime-local"]')).toBeTruthy();
  expect(button('Guardar configuración').disabled).toBe(true);
  await act(async()=>button('Cancelar').click());
  expect(element.querySelector('input[type="datetime-local"]')).toBeNull();
});
