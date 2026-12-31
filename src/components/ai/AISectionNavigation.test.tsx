// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, useNavigate, useLocation, useSearchParams } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import AISectionNavigation, { getAIHubView, aiSection } from './AISectionNavigation';

it('uses the actual URL, opens sections with one click and supports browser navigation',async()=>{
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
  const host=document.createElement('div');document.body.append(host);const root=createRoot(host);
  function Probe(){
    const loc=useLocation(),navigate=useNavigate(),[params]=useSearchParams();
    return <><AISectionNavigation/><output>{loc.pathname+loc.search}</output><button onClick={()=>navigate(-1)}>Atrás</button><span data-view={getAIHubView(params.get('view'))}/></>;
  }
  try{
    await act(async()=>root.render(<MemoryRouter initialEntries={['/ia/conocimientos/probar?prueba=abc']}><Probe/></MemoryRouter>));
    expect(host.querySelector('[aria-current="page"]')?.textContent).toBe('Atención');
    const click=async(label:string)=>{const el=[...host.querySelectorAll('a,button')].find(e=>e.textContent===label) as HTMLElement;expect(el).toBeTruthy();await act(async()=>el.click());};
    await click('Agentes');expect(host.querySelector('output')?.textContent).toBe('/ia/conocimientos/agentes');
    expect(host.querySelector('[aria-current="page"]')?.textContent).toBe('Agentes');
    await click('Tareas');expect(host.querySelector('[data-view]')?.getAttribute('data-view')).toBe('tasks');
    await click('Configuración');expect(host.querySelector('[data-view]')?.getAttribute('data-view')).toBe('connection');
    await click('Atrás');expect(host.querySelector('[data-view]')?.getAttribute('data-view')).toBe('tasks');
    expect(host.querySelectorAll('[aria-current="page"]')).toHaveLength(1);
  }finally{await act(async()=>root.unmount());host.remove();vi.unstubAllGlobals();}
});
it('classifies retained direct links and invalid views without pretending tools are agents',()=>{
  expect(aiSection('/ia/conocimientos/mejoras','chats')).toBe('attention');
  expect(aiSection('/ia/conocimientos/marketing','chats')).toBe('activity');
  expect(aiSection('/ia/conocimientos/doc/123/editar','chats')).toBe('knowledge');
  expect(getAIHubView('unknown')).toBe('chats');
});
