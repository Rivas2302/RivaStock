// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Product } from '../../types';
import { getProductVariant, withProductVariant } from '../../lib/productVariants';
import ProductVariantFields from './ProductVariantFields';

const base: Product = {
  id: 'base', name: 'Parlante', categoryId: 'c', category: 'Audio', purchasePrice: 10,
  salePrice: 20, stock: 5, minStock: 1, showInCatalog: true, ownerUid: 'u', createdAt: '', updatedAt: '',
};
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

function input(label: string): HTMLInputElement {
  const row = [...host.querySelectorAll('label')].find(item => item.textContent?.includes(label));
  if (!row?.querySelector('input')) throw new Error('Campo no encontrado');
  return row.querySelector('input')!;
}
async function change(field: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

describe('editor de variantes', () => {
  it('activa las variantes y permite editar tipo y valor', async () => {
    let current: Partial<Product> = base;
    function Editor() {
      const [form, setForm] = useState<Partial<Product>>(base);
      current = form;
      return <ProductVariantFields form={form} setForm={setForm} products={[base]} />;
    }
    await act(async () => root.render(<Editor />));
    await act(async () => input('Este producto tiene variantes').click());
    await change(input('Valor de esta variante'), 'Rosa');
    expect(getProductVariant(current)).toMatchObject({ name: 'Parlante', attribute: 'Color', value: 'Rosa' });
  });

  it('vincula un producto existente desde una variante guardada', async () => {
    const anchor = withProductVariant(base, {
      groupId: 'group', name: 'Parlante', attribute: 'Color', value: 'Rosa',
    });
    const target = { ...base, id: 'target', name: 'Parlante azul' };
    const link = vi.fn().mockResolvedValue(undefined);
    function Editor() {
      const [form, setForm] = useState<Partial<Product>>(anchor);
      return <ProductVariantFields form={form} setForm={setForm} products={[anchor, target]} onLinkExisting={link} />;
    }
    await act(async () => root.render(<Editor />));
    const select = host.querySelector('select')!;
    await act(async () => {
      select.value = target.id;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const labels = [...host.querySelectorAll('label')].filter(item => item.textContent?.includes('Valor de la variante'));
    await change(labels[labels.length - 1].querySelector('input')!, 'Azul');
    const button = [...host.querySelectorAll('button')].find(item => item.textContent?.includes('Vincular producto'))!;
    await act(async () => button.click());
    expect(link).toHaveBeenCalledWith('base', 'target', 'Azul');
  });
});
