import { useState, type Dispatch, type SetStateAction } from 'react';
import type { Product } from '../../types';
import {
  getProductVariant, getVariantSiblings, variantProductName, withProductVariant,
} from '../../lib/productVariants';

interface Props {
  form: Partial<Product>;
  setForm: Dispatch<SetStateAction<Partial<Product>>>;
  products: Product[];
  onLinkExisting?: (anchorId: string, productId: string, value: string) => Promise<void>;
}

export function isVariantNameLocked(form: Partial<Product>, products: Product[]): boolean {
  const variant = getProductVariant(form);
  return Boolean(variant && products.some(product =>
    product.id !== form.id && getProductVariant(product)?.groupId === variant.groupId,
  ));
}

export default function ProductVariantFields({ form, setForm, products, onLinkExisting }: Props) {
  const [search, setSearch] = useState('');
  const [targetId, setTargetId] = useState('');
  const [targetValue, setTargetValue] = useState('');
  const [linkError, setLinkError] = useState('');
  const [linking, setLinking] = useState(false);
  const variant = getProductVariant(form);
  const locked = isVariantNameLocked(form, products);
  const siblings = variant ? getVariantSiblings(form as Product, products) : [];
  const savedAnchor = products.find(product => product.id === form.id);
  const savedVariant = savedAnchor && getProductVariant(savedAnchor);
  const canLink = Boolean(savedVariant && variant && form.name?.trim() === savedVariant.name
    && JSON.stringify(variant) === JSON.stringify(savedVariant));
  const candidates = products.filter(product => !product.catalogOnly && !getProductVariant(product)
    && product.name.toLocaleLowerCase('es-AR').includes(search.trim().toLocaleLowerCase('es-AR'))).slice(0, 100);
  const link = async () => {
    if (!savedAnchor || !targetId || !targetValue.trim() || !onLinkExisting || linking) return;
    setLinking(true);
    setLinkError('');
    try {
      await onLinkExisting(savedAnchor.id, targetId, targetValue.trim());
      setTargetId('');
      setTargetValue('');
      setSearch('');
    } catch (error) {
      setLinkError(error instanceof Error ? error.message : 'No se pudo vincular el producto.');
    } finally {
      setLinking(false);
    }
  };
  const input = 'mt-1 min-h-11 w-full rounded-xl border border-slate-300 bg-transparent px-3 text-base dark:border-slate-600';
  const update = (field: 'attribute' | 'value', value: string) => setForm(current => {
    const currentVariant = getProductVariant(current);
    return currentVariant ? withProductVariant(current, { ...currentVariant, [field]: value }) : current;
  });
  return (
    <fieldset className="space-y-3 rounded-2xl border border-slate-300 p-4 dark:border-slate-700">
      <legend className="px-1 text-sm font-semibold">Variantes del producto</legend>
      <label className="flex min-h-11 items-center gap-3 text-sm font-medium">
        <input type="checkbox" className="size-5 accent-indigo-600" checked={Boolean(variant)}
          onChange={event => {
            const checked = event.target.checked;
            setForm(current => {
              const existing = getProductVariant(current);
              if (checked) {
                return withProductVariant(current, {
                  groupId: crypto.randomUUID(), name: current.name?.trim() ?? '', attribute: 'Color', value: '',
                });
              }
              return withProductVariant({
                ...current, name: existing ? variantProductName({ ...existing, name: current.name ?? existing.name }) : current.name,
              }, null);
            });
          }}
        />
        Este producto tiene variantes
      </label>
      {variant && <>
        <p className="text-sm text-slate-600 dark:text-slate-300">
          Usá el nombre del producto base y asigná un valor a esta variante. Cada una conserva su stock, precio y código.
        </p>
        {locked && <p className="text-xs text-slate-500 dark:text-slate-400">
          El nombre y el tipo se mantienen iguales en toda la familia.
        </p>}
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="text-sm font-medium">Tipo de variante
            <input className={input} value={variant.attribute} maxLength={80} readOnly={locked}
              placeholder="Color" onChange={event => update('attribute', event.target.value)} />
          </label>
          <label className="text-sm font-medium">Valor de esta variante
            <input className={input} value={variant.value} maxLength={80}
              placeholder="Rosa" onChange={event => update('value', event.target.value)} />
          </label>
        </div>
        {siblings.length > 0 && <div className="text-sm">
          <p className="mb-1 font-semibold">Variantes guardadas</p>
          <ul className="space-y-1">
            {siblings.map(item => <li key={item.id} className="flex justify-between gap-3">
              <span>{getProductVariant(item)?.value || item.name}{item.id === form.id ? ' (actual)' : ''}</span>
              <span className="text-slate-500">{item.stock} u.</span>
            </li>)}
          </ul>
        </div>}
        {onLinkExisting && (canLink ? <div className="space-y-2 border-t border-slate-300 pt-3 dark:border-slate-700">
          <p className="text-sm font-semibold">Vincular un producto existente</p>
          <label className="block text-sm">Buscar producto
            <input className={input} value={search} onChange={event => { setSearch(event.target.value); setTargetId(''); }}
              placeholder="Nombre del producto" />
          </label>
          <label className="block text-sm">Producto
            <select className={input} value={targetId} onChange={event => setTargetId(event.target.value)}>
              <option value="">Seleccionar producto</option>
              {candidates.map(product => <option key={product.id} value={product.id}>{product.name} · {product.stock} u.</option>)}
            </select>
          </label>
          <label className="block text-sm">Valor de la variante
            <input className={input} value={targetValue} maxLength={80} onChange={event => setTargetValue(event.target.value)}
              placeholder="Azul" />
          </label>
          <p className="text-xs text-slate-500">Se actualizará su nombre para incluir el valor. Conserva su stock e historial.</p>
          {linkError && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{linkError}</p>}
          <button type="button" disabled={!targetId || !targetValue.trim() || linking} onClick={() => void link()}
            className="min-h-11 rounded-xl border border-slate-300 px-3 text-sm font-semibold disabled:opacity-50 dark:border-slate-600">
            {linking ? 'Vinculando…' : 'Vincular producto'}
          </button>
        </div> : <p className="text-xs text-slate-500">Guardá la variante actual para vincular productos existentes.</p>)}
        <p className="text-xs text-slate-500 dark:text-slate-400">
          Guardá y agregá otra variante para cargar el siguiente color o medida.
        </p>
      </>}
    </fieldset>
  );
}
