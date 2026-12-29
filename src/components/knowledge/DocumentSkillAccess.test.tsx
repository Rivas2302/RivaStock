// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mocks=vi.hoisted(()=>({rpc:vi.fn()}));
vi.mock('../../lib/omnichannel/api',()=>({rpc:mocks.rpc}));
import DocumentSkillAccess from './DocumentSkillAccess';

let root:Root, element:HTMLDivElement;
beforeEach(()=>{
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
  element=document.createElement('div');document.body.appendChild(element);root=createRoot(element);
  mocks.rpc.mockImplementation(async(name:string,args:Record<string,unknown>)=>{
    if(name==='ai_document_source_manage')return [{version_id:'v',destination:'ventas'}];
    if(name==='ai_skill_manage')return [{version_id:'v',destination:'ventas',revision:'r',description:'Garantías',conditions:['garantía']}];
    if(name==='ai_change_manage')return {id:'change',status:'testing',simulation_id:'sim',checks:[],stale:false};
    if(name==='ai_teaching_simulation_manage')return {status:'queued',result:null};
    throw new Error('Unexpected RPC '+name+' '+String(args.p_action));
  });
});
afterEach(()=>{act(()=>root.unmount());element.remove();vi.unstubAllGlobals();vi.resetAllMocks();});

it('reviews a sales Skill before changing it',async()=>{
  await act(async()=>root.render(<DocumentSkillAccess documentId="doc" versionId="v" canWrite/>));
  const select=element.querySelector('select')!;
  await act(async()=>{select.value='ventas';select.dispatchEvent(new Event('change',{bubbles:true}));});
  const button=(label:string)=>Array.from(element.querySelectorAll('button')).find(b=>b.textContent===label)!;
  await act(async()=>button('Retirar').click());
  expect(element.textContent).toContain('Probar antes de activar');
  await act(async()=>button('Iniciar prueba').click());
  expect(mocks.rpc).toHaveBeenCalledWith('ai_change_manage',expect.objectContaining({p_action:'create',p_kind:'skill',
    p_payload:expect.objectContaining({operation:'remove',destination:'ventas',document_id:'doc',version_id:'v',previous_revision:'r'})}));
  expect(mocks.rpc.mock.calls.filter(([name])=>name==='ai_skill_manage')).toHaveLength(1);
});
