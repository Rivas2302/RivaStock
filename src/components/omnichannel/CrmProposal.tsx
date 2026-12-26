import { useState } from 'react';
import { rpc } from '../../lib/omnichannel/api';

type Customer = { id: string; name: string };
type Product = { id: string; name: string; sale_price: number };
type Snapshot = { customerName: string; items: Array<{ productName: string; quantity: number; unitPrice: number }>; total: number };
type Proposal = { id: string; kind: 'link' | 'quote' | 'order'; snapshot: Snapshot };
type Status = { kind: 'quote' | 'order'; status: string; created_at: string };
const btn = 'rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold dark:border-slate-600 disabled:opacity-50';
const input = 'w-full min-w-0 rounded-lg border border-slate-300 bg-transparent p-2 text-sm dark:border-slate-600';

export default function CrmProposal({ conversationId }: { conversationId: string }) {
  const [query,setQuery] = useState('');
  const [customers,setCustomers] = useState<Customer[]>([]);
  const [products,setProducts] = useState<Product[]>([]);
  const [customer,setCustomer] = useState('');
  const [product,setProduct] = useState('');
  const [quantity,setQuantity] = useState(1);
  const [address,setAddress] = useState('');
  const [proposal,setProposal] = useState<Proposal | null>(null);
  const [message,setMessage] = useState('');
  const [busy,setBusy] = useState(false);
  const [statuses,setStatuses] = useState<Status[] | null>(null);
  async function run(action: () => Promise<void>) {
    setBusy(true); setMessage('');
    try { await action(); } catch (e) { setMessage(e instanceof Error ? e.message : 'No se pudo completar la operación.'); }
    finally { setBusy(false); }
  }
  function prepare(kind: Proposal['kind']) {
    void run(async () => {
      const next = await rpc<Proposal>('omni_crm_propose',{
        p_conversation:conversationId,p_kind:kind,p_customer:customer,
        p_items:kind === 'link' ? [] : [{productId:product,quantity}],p_address:address,
      });
      setProposal(next);
    });
  }
  return <details className="mt-4 rounded-xl border border-slate-200 p-3 dark:border-slate-700">
    <summary className="cursor-pointer font-semibold">Preparar acción de CRM</summary>
    <div className="mt-3 space-y-3">
      <form className="flex gap-2" onSubmit={e => { e.preventDefault(); void run(async () => {
        const result = await rpc<{customers:Customer[];products:Product[]}>('omni_crm_options',{p_query:query.trim()});
        setCustomers(result.customers); setProducts(result.products);
      }); }}><input className={input} placeholder="Buscar cliente o producto" value={query} maxLength={100} onChange={e => setQuery(e.target.value)}/>
        <button className={btn} disabled={busy || query.trim().length<2}>Buscar</button></form>
      <select className={input} value={customer} onChange={e => { setCustomer(e.target.value); setProposal(null); }}>
        <option value="">Seleccionar cliente</option>{customers.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
      </select>
      <select className={input} value={product} onChange={e => { setProduct(e.target.value); setProposal(null); }}>
        <option value="">Seleccionar producto</option>{products.map(p => <option key={p.id} value={p.id}>{p.name} · $ {Number(p.sale_price).toLocaleString('es-AR')}</option>)}
      </select>
      <input className={input} type="number" min={1} max={1000} value={quantity} onChange={e => { setQuantity(Number(e.target.value)); setProposal(null); }}/>
      <input className={input} placeholder="Dirección para pedido (opcional)" maxLength={300} value={address} onChange={e => { setAddress(e.target.value); setProposal(null); }}/>
      <div className="flex flex-wrap gap-2">
        <button className={btn} disabled={busy || !customer} onClick={() => prepare('link')}>Proponer vínculo</button>
        <button className={btn} disabled={busy || !customer || !product || !Number.isInteger(quantity) || quantity<1 || quantity>1000} onClick={() => prepare('quote')}>Preparar presupuesto</button>
        <button className={btn} disabled={busy || !customer || !product || !Number.isInteger(quantity) || quantity<1 || quantity>1000} onClick={() => prepare('order')}>Preparar pedido</button>
      </div>
      {proposal && <div className="rounded-lg border border-indigo-300 p-3 text-sm">
        <p className="font-semibold">Revisar propuesta · {proposal.kind === 'link' ? 'Vínculo' : proposal.kind === 'quote' ? 'Presupuesto' : 'Pedido'}</p>
        <p>{proposal.snapshot.customerName}</p>
        {proposal.snapshot.items.map((i,n) => <p key={n}>{i.productName} × {i.quantity} · $ {i.unitPrice.toLocaleString('es-AR')}</p>)}
        {proposal.kind !== 'link' && <p>Total · $ {proposal.snapshot.total.toLocaleString('es-AR')}</p>}
        <button className={btn} disabled={busy} onClick={() => {
          if (!window.confirm('¿Confirmar esta acción en el CRM?')) return;
          void run(async () => { await rpc('omni_crm_confirm',{p_id:proposal.id}); setProposal(null); setMessage('Acción confirmada en el CRM.'); });
        }}>Confirmar acción</button>
      </div>}
      <button className={btn} disabled={busy} onClick={() => void run(async () => {
        setStatuses(await rpc<Status[]>('omni_crm_status',{p_conversation:conversationId}));
      })}>Consultar estados</button>
      {statuses && (statuses.length ? statuses.map((s,i) => <p key={i} className="text-sm">
        {s.kind === 'quote' ? 'Presupuesto' : 'Pedido'} · {s.status} · {new Date(s.created_at).toLocaleDateString('es-AR')}
      </p>) : <p className="text-sm">No hay acciones confirmadas disponibles.</p>)}
      {message && <p role="status" className="text-sm">{message}</p>}
    </div>
  </details>;
}
