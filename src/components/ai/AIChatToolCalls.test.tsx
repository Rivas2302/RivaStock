import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { expect, it } from 'vitest';
import AIChatToolCalls from './AIChatToolCalls';

it('renders document links and structured tables from authorized results',()=>{
  const html=renderToStaticMarkup(<MemoryRouter><AIChatToolCalls calls={[
    {tool:'conocimiento_buscar',ok:true,row_count:1,error:null,created_at:'2027-01-01T12:00:00Z',
      deliverable:{kind:'documents',items:[{id:'00000000-0000-4000-8000-000000000001',title:'Guía',section:'Stock',excerpt:'Consultar'}]}},
    {tool:'categorias_listar',ok:true,row_count:1,error:null,created_at:'2027-01-01T12:00:00Z',
      deliverable:{kind:'table',module:'stock',title:'Categorías',columns:[{key:'categoria',label:'Categoría',format:'text'}],rows:[{categoria:'Audio'}]}},
  ]}/></MemoryRouter>);
  expect(html).toContain('/ia/conocimientos/doc/00000000-0000-4000-8000-000000000001');
  expect(html).toContain('<table');
  expect(html).toContain('Audio');
});
