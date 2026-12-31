import { useCallback, useEffect, useState } from 'react';
import { rpc } from '../../lib/omnichannel/api';
import { createMarketingArtwork, type ArtworkInput } from '../../lib/marketingArtwork';

type Product={id:string;name:string;price:number;photos:string[]};
type Brand=Pick<ArtworkInput,'brand_name'|'logo_url'|'accent'>;
type Draft=ArtworkInput & {id:string;product_id:string;caption:string;revision:number;current_price?:number};
const button='rounded-lg border border-[var(--line)] px-3 py-2 text-sm font-semibold disabled:opacity-50';
const field='block w-full rounded-lg border border-[var(--line)] bg-[var(--surface)] p-2 text-sm';
function searchTerm(value:string) {
  return value.trim().replace(/^.*\binstagram\b\s*/i,'')
    .replace(/^.*?\b(?:publicaci[oó]n|post)\b\s*/i,'')
    .replace(/^(?:de|del|para)\s+/i,'').trim() || value.trim();
}
export default function MarketingDrafts() {
  const [brand,setBrand]=useState<Brand|null>(null);
  const [drafts,setDrafts]=useState<Draft[]>([]);
  const [query,setQuery]=useState('');
  const [products,setProducts]=useState<Product[]>([]);
  const [product,setProduct]=useState<Product|null>(null);
  const [draft,setDraft]=useState<Draft|null>(null);
  const [title,setTitle]=useState('');
  const [caption,setCaption]=useState('');
  const [photo,setPhoto]=useState('');
  const [art,setArt]=useState<Blob|null>(null);
  const [preview,setPreview]=useState('');
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const [revision,setRevision]=useState(0);
  const refresh=useCallback(async()=>{
    const [b,rows]=await Promise.all([rpc<Brand>('ai_marketing_draft_manage',{p_action:'brand'}),
      rpc<Draft[]>('ai_marketing_draft_manage',{p_action:'list'})]);
    setBrand(b);setDrafts(rows);
  },[]);
  useEffect(()=>{void refresh().catch(()=>setError('No se pudieron cargar los borradores.'));},[refresh]);
  const price=product?.price??draft?.price??0;
  const artBrand=draft??brand;
  const stale=!product && typeof draft?.current_price==='number' && draft.current_price!==draft.price;
  useEffect(()=>{
    let live=true;let url='';
    setArt(null);setPreview('');
    if(!photo || !title.trim() || !artBrand || price<=0 || stale)return;
    const timer=window.setTimeout(()=>{
      void createMarketingArtwork({...artBrand,title,price,photo_url:photo}).then(blob=>{
        if(!live)return;
        url=URL.createObjectURL(blob);setPreview(url);setArt(blob);
      }).catch(e=>{if(live)setError(e instanceof Error?e.message:'No se pudo generar la imagen.');});
    },300);
    return ()=>{live=false;window.clearTimeout(timer);if(url)URL.revokeObjectURL(url);};
  },[photo,title,price,artBrand,revision,stale]);
  async function search() {
    setBusy(true);setError('');
    try {setProducts(await rpc<Product[]>('ai_marketing_draft_manage',{p_action:'search',p_data:{query:searchTerm(query)}}));}
    catch(e){setError(e instanceof Error?e.message:'No se pudo buscar.');}finally{setBusy(false);}
  }
  function choose(p:Product) {
    setProduct(p);setPhoto(p.photos[0]??'');setTitle(p.name);setCaption(p.name+' · $ '+p.price.toLocaleString('es-AR'));
    setError('');
  }
  async function open(id:string) {
    setBusy(true);setError('');
    try {
      const d=await rpc<Draft>('ai_marketing_draft_manage',{p_action:'get',p_id:id});
      setDraft(d);setProduct(null);setTitle(d.title);setCaption(d.caption);setPhoto(d.photo_url);
      if(d.current_price!==d.price)setError('El precio cambió. Elegí nuevamente el producto antes de guardar.');
    } catch(e){setError(e instanceof Error?e.message:'No se pudo abrir.');}finally{setBusy(false);}
  }
  function reset(){setDraft(null);setProduct(null);setTitle('');setCaption('');setPhoto('');setProducts([]);setError('');}
  async function save() {
    if(!photo||!title.trim()||(!product&&!draft))return;
    setBusy(true);setError('');
    try {
      const d=await rpc<Draft>('ai_marketing_draft_manage',{p_action:'save',p_id:draft?.id??null,
        p_revision:draft?.revision??null,p_data:{product_id:product?.id??draft!.product_id,photo_url:photo,
          title,caption,price}});
      setDraft(d);setProduct(null);await refresh();
    } catch(e){setError(e instanceof Error?e.message:'No se pudo guardar.');}finally{setBusy(false);}
  }
  async function remove(d:Draft) {
    if(!window.confirm('¿Eliminar este borrador?'))return;
    setBusy(true);setError('');
    try {await rpc('ai_marketing_draft_manage',{p_action:'delete',p_id:d.id,p_revision:d.revision});
      if(draft?.id===d.id)reset();await refresh();
    }catch(e){setError(e instanceof Error?e.message:'No se pudo eliminar.');}finally{setBusy(false);}
  }
  async function download(){
    if(!art)return;
    setBusy(true);setError('');
    try {
      await rpc('ai_marketing_draft_manage',{p_action:'verify',p_data:{product_id:product?.id??draft?.product_id,
        price,photo_url:photo}});
      const url=URL.createObjectURL(art),a=document.createElement('a');
      a.href=url;a.download='publicacion-instagram.png';a.click();window.setTimeout(()=>URL.revokeObjectURL(url),1000);
    } catch(e){setError(e instanceof Error?e.message:'No se pudo verificar el producto.');}finally{setBusy(false);}
  }
  return <section className="space-y-4">
    <h2 className="text-lg font-bold">Composición de imágenes de producto</h2>
    <p className="text-sm text-[var(--ink-muted)]">Herramienta auxiliar de diseño: compone una imagen con la foto, el logo y el precio del catálogo. No genera imágenes con IA ni publica en redes.</p>
    <div className="flex flex-wrap gap-2"><input className={field+' flex-1'} value={query} onChange={e=>setQuery(e.target.value)}
      placeholder="Buscar por nombre de producto" maxLength={160}/>
      <button className={button} disabled={busy||query.trim().length<2} onClick={()=>void search()}>Buscar producto</button>
      <button className={button} onClick={reset}>Nuevo borrador</button></div>
    {products.length>0&&<div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{products.map(p=><button key={p.id} className={`flex items-center gap-3 rounded-xl border p-3 text-left ${product?.id===p.id?'border-[var(--brand)] bg-[var(--brand-soft)]':'border-[var(--line)] bg-[var(--surface)]'}`} onClick={()=>choose(p)}>
      {p.photos[0]?<img src={p.photos[0]} alt="" loading="lazy" className="size-16 shrink-0 rounded-lg object-cover"/>:<span className="grid size-16 shrink-0 place-items-center rounded-lg bg-[var(--surface-muted)] text-xs">Sin foto</span>}<span className="min-w-0"><strong className="block text-sm">{p.name}</strong><span className="text-sm text-[var(--ink-muted)]">$ {p.price.toLocaleString('es-AR')}</span></span></button>)}</div>}
    {(product||draft) && <div className="space-y-3 rounded-xl border border-[var(--line)] p-4">
      {product && <fieldset className="space-y-2"><legend className="text-sm font-semibold">Foto del producto</legend><div className="flex flex-wrap gap-2">{product.photos.map((p,i)=><button type="button" key={p} aria-label={`Seleccionar foto ${i+1}`} aria-pressed={photo===p} className={`rounded-lg border-2 p-0.5 ${photo===p?'border-[var(--brand)]':'border-[var(--line)]'}`} onClick={()=>setPhoto(p)}><img src={p} alt={`Foto ${i+1}`} className="size-16 rounded-md object-cover"/></button>)}</div></fieldset>}
      <label className="block text-sm">Título<input className={field} value={title} maxLength={140} onChange={e=>setTitle(e.target.value)}/></label>
      <label className="block text-sm">Texto de la publicación<textarea className={field} value={caption} maxLength={2000} rows={4} onChange={e=>setCaption(e.target.value)}/></label>
      {preview && <img src={preview} alt="Vista previa de la publicación" className="max-h-96 rounded-lg object-contain"/>}
      <div className="flex flex-wrap gap-2">
        <button className={button} disabled={busy||!art||!photo||stale} onClick={()=>void save()}>Guardar borrador</button>
        <button className={button} disabled={!art} onClick={()=>setRevision(v=>v+1)}>Actualizar vista previa</button>
        <button className={button} disabled={busy||!art} onClick={()=>void download()}>Descargar PNG</button>
      </div>
    </div>}
    {error && <p role="alert">{error}</p>}
    <h3 className="font-semibold">Borradores guardados</h3>
    {drafts.map(d=><div key={d.id} className="flex flex-wrap items-center gap-2 border-t border-[var(--line)] py-2">
      <span className="flex-1 text-sm">{d.title}</span><button className={button} disabled={busy} onClick={()=>void open(d.id)}>Abrir</button>
      <button className={button} disabled={busy} onClick={()=>void remove(d)}>Eliminar</button></div>)}
  </section>;
}
