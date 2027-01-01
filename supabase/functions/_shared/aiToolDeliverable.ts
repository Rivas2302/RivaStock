type Row = Record<string, unknown>;
type Column = {key:string;label:string;format:'text'|'money'|'number'};
export type ToolDeliverable =
  | { kind:'products'; items:Array<{id:string;nombre:string;categoria:string;precio_venta:number|null;stock:number|null;imagen:string|null}>; total:number }
  | { kind:'sales'; total:number|null; count:number|null; average:number|null }
  | { kind:'documents'; items:Array<{id:string;title:string;section:string;excerpt:string}> }
  | { kind:'table'; module:'stock'|'ventas'|'pedidos'|'caja'; title:string;
      columns:Column[]; rows:Array<Record<string,string|number|null>> };
const object = (v: unknown): Row | null => v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Row : null;
const uuid = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const label = (v: unknown, limit: number) => typeof v === 'string' ? v.slice(0, limit) : '';
const number = (v: unknown) => typeof v === 'number' && Number.isFinite(v) ? v : null;
function photo(v: unknown): string | null {
  if (typeof v !== 'string' || v.length > 1500) return null;
  try { const url = new URL(v); return url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash ? url.href : null; }
  catch { return null; }
}

// Deliberately project only fields already returned by an authorized tool.
export function makeToolDeliverable(tool: string, result: unknown): ToolDeliverable | null {
  const data = object(result);
  if (!data || data.error) return null;
  if (tool === 'productos_buscar' || tool === 'producto_ver') {
    const source = tool === 'producto_ver' ? [data] : Array.isArray(data.items) ? data.items : [];
    const items = source.slice(0, 25).flatMap(value => {
      const row = object(value);
      if (!row || !uuid(row.id) || !label(row.nombre, 160)) return [];
      return [{ id: row.id, nombre: label(row.nombre, 160), categoria: label(row.categoria, 100),
        precio_venta: number(row.precio_venta), stock: number(row.stock),
        imagen: photo(row.imagen) ?? (Array.isArray(row.imagenes) ? row.imagenes.map(photo).find(Boolean) ?? null : null) }];
    });
    const deliverable={ kind: 'products' as const, items, total: number(data.total) ?? items.length };
    while(items.length && new TextEncoder().encode(JSON.stringify(deliverable)).byteLength>14000) items.pop();
    return deliverable;
  }
  if (tool === 'ventas_resumen' && number(data.total_vendido) !== null && number(data.cantidad_ventas) !== null) {
    return { kind: 'sales', total: number(data.total_vendido), count: number(data.cantidad_ventas),
      average: number(data.ticket_promedio) };
  }
  if (tool === 'caja_resumen' && Array.isArray(data.gastos_por_categoria)) {
    const rows = data.gastos_por_categoria.slice(0, 25).flatMap(value => {
      const row = object(value);
      return row ? [{ categoria: label(row.categoria, 120), monto: number(row.monto), cantidad: number(row.cantidad) }] : [];
    });
    return { kind:'table', module:'caja', title:'Gastos pagados por categoría', columns:[
      {key:'categoria',label:'Categoría',format:'text'}, {key:'monto',label:'Monto',format:'money'},
      {key:'cantidad',label:'Movimientos',format:'number'},
    ], rows };
  }
  if (tool==='conocimiento_buscar' && Array.isArray(data.items)) {
    const deliverable={kind:'documents' as const,items:data.items.slice(0,8).flatMap(value=>{
      const row=object(value);
      if(!row||!uuid(row.document_id))return [];
      return [{id:row.document_id,title:label(row.title,160),section:label(row.section_path,160),excerpt:label(row.content,400)}];
    })};
    while(deliverable.items.length && new TextEncoder().encode(JSON.stringify(deliverable)).byteLength>14000)deliverable.items.pop();
    return deliverable;
  }
  const tables:Record<string,{module:'stock'|'ventas'|'pedidos'|'caja';title:string;columns:Column[]}> = {
    caja_movimientos:{module:'caja',title:'Movimientos de caja',columns:[
      {key:'fecha',label:'Fecha',format:'text'},{key:'descripcion',label:'Descripción',format:'text'},
      {key:'tipo',label:'Tipo',format:'text'},{key:'estado',label:'Estado',format:'text'},{key:'monto',label:'Monto',format:'money'}]},
    caja_cierres:{module:'caja',title:'Cierres de caja',columns:[
      {key:'fecha',label:'Fecha',format:'text'},{key:'efectivo_contado',label:'Contado',format:'money'},
      {key:'efectivo_esperado',label:'Esperado',format:'money'},{key:'diferencia',label:'Diferencia',format:'money'}]},
    categorias_listar:{module:'stock',title:'Categorías',columns:[
      {key:'categoria',label:'Categoría',format:'text'},{key:'productos',label:'Productos',format:'number'}]},
    stock_movimientos:{module:'stock',title:'Movimientos de stock',columns:[
      {key:'fecha',label:'Fecha',format:'text'},{key:'movimiento',label:'Movimiento',format:'text'},
      {key:'cantidad',label:'Cantidad',format:'number'},{key:'stock_resultante',label:'Stock',format:'number'}]},
    productos_mas_vendidos:{module:'ventas',title:'Productos más vendidos',columns:[
      {key:'producto',label:'Producto',format:'text'},{key:'unidades',label:'Unidades',format:'number'},{key:'monto',label:'Monto',format:'money'}]},
    ventas_listar:{module:'ventas',title:'Ventas consultadas',columns:[
      {key:'fecha',label:'Fecha',format:'text'},{key:'estado',label:'Estado',format:'text'},{key:'total',label:'Total',format:'money'}]},
    pedidos_listar:{module:'pedidos',title:'Pedidos consultados',columns:[
      {key:'codigo',label:'Código',format:'text'},{key:'fecha',label:'Fecha',format:'text'},
      {key:'estado',label:'Estado',format:'text'},{key:'total',label:'Total',format:'money'}]},
  };
  const table=tables[tool];
  if(table&&Array.isArray(data.items)) {
    const rows=data.items.slice(0,25).flatMap(value=>{
      const row=object(value);
      if(!row)return [];
      return [Object.fromEntries(table.columns.map(c=>[c.key,c.format==='text'?label(row[c.key],160):number(row[c.key])]))];
    });
    const deliverable={kind:'table' as const,...table,rows};
    while(rows.length && new TextEncoder().encode(JSON.stringify(deliverable)).byteLength>14000)rows.pop();
    return deliverable;
  }
  return null;
}
