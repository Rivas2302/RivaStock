import { describe, expect, it } from 'vitest';
import { makeToolDeliverable } from '../../supabase/functions/_shared/aiToolDeliverable';

const id='00000000-0000-4000-8000-000000000001';
describe('authorized tool deliverables',()=>{
  it('projects only product fields and excludes private costs and credential-bearing images',()=>{
    const value=makeToolDeliverable('producto_ver',{id,nombre:'Auriculares',precio_venta:25000,precio_compra:12000,
      stock:4,imagen:'https://example.com/photo?token=secret',imagenes:['https://example.com/public.jpg'],telefono:'123'});
    expect(value).toEqual({kind:'products',total:1,items:[{id,nombre:'Auriculares',categoria:'',precio_venta:25000,stock:4,imagen:'https://example.com/public.jpg'}]});
  });
  it('bounds lists, rejects malformed records and never projects unsupported tools',()=>{
    const items=Array.from({length:30},()=>({id,nombre:'Producto',stock:1}));
    const result=makeToolDeliverable('productos_buscar',{items,total:30});
    expect(result?.kind==='products'&&result.items.length).toBe(25);
    expect(makeToolDeliverable('producto_ver',{error:'No existe'})).toBeNull();
    expect(makeToolDeliverable('clientes_buscar',{items:[{nombre:'Privado'}]})).toBeNull();
    expect(makeToolDeliverable('ventas_resumen',{total_vendido:100,cantidad_ventas:2,ticket_promedio:50}))
      .toEqual({kind:'sales',total:100,count:2,average:50});
  });
  it('retains authorized document references and projects tables without customer details',()=>{
    expect(makeToolDeliverable('conocimiento_buscar',{items:[{document_id:id,title:'Guía',section_path:'Stock',content:'Consultar',secret:'hidden'}]}))
      .toEqual({kind:'documents',items:[{id,title:'Guía',section:'Stock',excerpt:'Consultar'}]});
    const table=makeToolDeliverable('pedidos_listar',{items:[{codigo:'P-1',fecha:'2027-01-01',estado:'Nuevo',total:100,cliente:'Privado'}]});
    expect(table?.kind==='table'&&table.rows).toEqual([{codigo:'P-1',fecha:'2027-01-01',estado:'Nuevo',total:100}]);
  });
});
