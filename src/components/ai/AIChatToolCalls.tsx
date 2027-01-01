import type { AIChatToolCall } from '../../lib/aiBridge';
import { Link } from 'react-router-dom';

const TOOL_LABELS: Record<string, { label: string; group: string }> = {
  negocio_resumen: { label: 'Resumen del negocio', group: 'RivaStock' },
  productos_buscar: { label: 'Búsqueda de productos', group: 'productos' },
  producto_ver: { label: 'Ficha de producto', group: 'productos' },
  categorias_listar: { label: 'Categorías', group: 'productos' },
  ventas_resumen: { label: 'Resumen de ventas', group: 'ventas' },
  ventas_listar: { label: 'Lista de ventas', group: 'ventas' },
  productos_mas_vendidos: { label: 'Productos más vendidos', group: 'ventas' },
  caja_resumen: { label: 'Resumen de caja', group: 'caja' },
  caja_movimientos: { label: 'Movimientos de caja', group: 'caja' },
  caja_cierres: { label: 'Cierres de caja', group: 'caja' },
  presupuestos_listar: { label: 'Presupuestos', group: 'presupuestos' },
  proveedores_buscar: { label: 'Proveedores', group: 'proveedores' },
  compras_proveedor_listar: { label: 'Pedidos a proveedores', group: 'proveedores' },
  ingresos_stock_listar: { label: 'Ingresos de mercadería', group: 'stock' },
  cuenta_cliente_movimientos: { label: 'Cuenta corriente de clientes', group: 'clientes' },
  pedidos_listar: { label: 'Lista de pedidos', group: 'pedidos' },
  pedido_ver: { label: 'Detalle de pedido', group: 'pedidos' },
  clientes_buscar: { label: 'Búsqueda de clientes', group: 'clientes' },
  catalogo_config: { label: 'Configuración del catálogo', group: 'RivaStock' },
  lista_revendedores_buscar: { label: 'Lista de revendedores', group: 'revendedores' },
  stock_movimientos: { label: 'Movimientos de stock', group: 'productos' },
  conocimiento_buscar: { label: 'Búsqueda en Conocimientos', group: 'Conocimientos' },
};

const money=(n:number|null|undefined)=>n==null?'Sin precio':new Intl.NumberFormat('es-AR',{style:'currency',currency:'ARS',maximumFractionDigits:0}).format(n);

function Deliverable({call}:{call:AIChatToolCall}) {
  const d=call.deliverable;
  if(!call.ok||!d)return null;
  const title=d.kind==='products'?'Productos consultados':d.kind==='sales'?'Resumen de ventas':d.kind==='documents'?'Documentos consultados':d.title;
  const modulePath=d.kind==='products'?'/stock':d.kind==='sales'?'/ventas':d.kind==='table'?'/'+d.module:'/ia/conocimientos/biblioteca';
  return <section className="mt-3 space-y-2 rounded-xl border border-[var(--line)] bg-[var(--surface)] p-3 text-sm" aria-label="Entregable de consulta">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p className="font-bold">{title}</p>
      <Link className="text-xs font-semibold underline underline-offset-2" to={modulePath}>Abrir módulo</Link>
    </div>
    <p className="text-xs text-[var(--ink-muted)]">Resultado guardado de la consulta · {new Date(call.created_at).toLocaleString('es-AR')}</p>
    {d.kind==='products'&&(d.items?.length?<div className="grid gap-2 sm:grid-cols-2">{d.items.map(item=><div key={item.id} className="flex gap-2 rounded-lg border border-[var(--line)] p-2">
      {item.imagen&&<img src={item.imagen} alt="" loading="lazy" referrerPolicy="no-referrer" className="size-14 rounded-md object-cover"/>}
      <div className="min-w-0"><p className="break-words font-semibold">{item.nombre}</p>
        <p className="text-xs">{money(item.precio_venta)} · Stock {item.stock??'sin dato'}</p>
        {item.categoria&&<p className="text-xs text-[var(--ink-muted)]">{item.categoria}</p>}</div>
    </div>)}</div>:<p>No hubo productos coincidentes.</p>)}
    {d.kind==='products'&&typeof d.total==='number'&&d.total>(d.items?.length??0)&&<p className="text-xs">Se muestran {d.items?.length??0} de {d.total} resultados.</p>}
    {d.kind==='sales'&&<dl className="grid grid-cols-2 gap-2 text-xs">
      <div><dt>Total vendido</dt><dd className="font-semibold">{money(d.total)}</dd></div>
      <div><dt>Ventas</dt><dd className="font-semibold">{d.count??'—'}</dd></div>
      <div><dt>Ticket promedio</dt><dd className="font-semibold">{money(d.average)}</dd></div>
    </dl>}
    {d.kind==='documents'&&(d.items.length?<div className="space-y-2">{d.items.map((item,index)=><div key={item.id+index} className="rounded-lg border border-[var(--line)] p-2">
      <Link className="font-semibold underline underline-offset-2" to={'/ia/conocimientos/doc/'+item.id}>{item.title||'Documento'}</Link>
      {item.section&&<p className="text-xs text-[var(--ink-muted)]">{item.section}</p>}
      {item.excerpt&&<p className="mt-1 whitespace-pre-wrap break-words text-xs">{item.excerpt}</p>}
    </div>)}</div>:<p>No hubo documentos coincidentes.</p>)}
    {d.kind==='table'&&(d.rows.length?<div className="overflow-x-auto"><table className="w-full text-left text-xs">
      <thead><tr>{d.columns.map(c=><th key={c.key} className="border-b border-[var(--line)] p-2">{c.label}</th>)}</tr></thead>
      <tbody>{d.rows.map((row,index)=><tr key={index}>{d.columns.map(c=><td key={c.key} className="border-b border-[var(--line)] p-2">
        {c.format==='money'?money(typeof row[c.key]==='number'?row[c.key] as number:null):row[c.key]??'—'}</td>)}</tr>)}</tbody>
    </table></div>:<p>No hubo resultados coincidentes.</p>)}
  </section>;
}

export default function AIChatToolCalls({ calls }: { calls: AIChatToolCall[] }) {
  if (calls.length === 0) return null;
  const grouped = new Map<string, number>();
  for (const call of calls) {
    if (!call.ok) continue;
    const label = TOOL_LABELS[call.tool]?.group ?? 'RivaStock';
    grouped.set(label, (grouped.get(label) ?? 0) + (call.row_count ?? 0));
  }
  const summary = grouped.size
    ? [...grouped].map(([label, count]) => `${label} (${count})`).join(', ')
    : `${calls.length} ${calls.length === 1 ? 'consulta' : 'consultas'}`;
  return <><details className="mt-2 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 py-2 text-xs text-[var(--ink-muted)]">
    <summary className="cursor-pointer select-none font-semibold">Consultó: {summary}</summary>
    <ul className="mt-2 space-y-1.5">
      {calls.map((call, index) => {
        const label = TOOL_LABELS[call.tool]?.label ?? 'Consulta de RivaStock';
        return <li key={`${call.tool}-${call.created_at}-${index}`} className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
          <span>{label}</span>
          <span className={call.ok ? '' : 'text-[var(--danger-ink)]'}>
            {call.ok ? `${call.row_count ?? 0} ${call.row_count === 1 ? 'resultado' : 'resultados'}` : call.error ?? 'No se pudo completar'}
          </span>
        </li>;
      })}
    </ul>
  </details>{calls.map((call,index)=><Deliverable key={call.id??index} call={call}/>)}</>;
}
