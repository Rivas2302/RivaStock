import { describe, expect, it } from 'vitest';
import type { Product } from '../types';
import {
  createNextVariantDraft, getProductVariant, getVariantSiblings, isVariantField,
  validateProductVariant, variantProductName, withProductVariant,
} from './productVariants';

const variant = { groupId: '10000000-0000-4000-8000-000000000001', name: 'Parlante', attribute: 'Color', value: 'Rosa' };
const product: Product = withProductVariant({
  id: 'p1', name: 'Parlante · Rosa', categoryId: 'c', category: 'Audio',
  purchasePrice: 100, salePrice: 200, stock: 5, minStock: 1, barcode: '123', images: ['foto'],
  showInCatalog: true, ownerUid: 'u', createdAt: '', updatedAt: '', customFields: { material: 'metal' },
}, variant);

describe('variantes de productos', () => {
  it('preserva los campos propios al agregar o quitar una variante', () => {
    expect(getProductVariant(product)).toEqual(variant);
    const plain = withProductVariant(product, null);
    expect(plain.customFields).toEqual({ material: 'metal' });
    expect(getProductVariant(plain)).toBeNull();
    expect(isVariantField('__rivastockVariantValue')).toBe(true);
    expect(isVariantField('material')).toBe(false);
  });

  it('crea un borrador independiente sin copiar stock ni código', () => {
    const next = createNextVariantDraft(product);
    expect(next.id).not.toBe(product.id);
    expect(next.stock).toBe(0);
    expect(next.barcode).toBeUndefined();
    expect(next.images).toEqual([]);
    expect(next.imageUrl).toBeUndefined();
    expect(next.salePrice).toBe(200);
    expect(getProductVariant(next)).toEqual({ ...variant, value: '' });
    expect(product.stock).toBe(5);
  });

  it('valida valores y evita duplicados sin bloquear la edición propia', () => {
    const draft = withProductVariant({ ...product, name: 'Parlante' }, { ...variant, value: ' rosa ' });
    expect(validateProductVariant(draft, [product])).toMatch(/ya existe/i);
    expect(validateProductVariant(draft, [product], product.id)).toBeNull();
    expect(validateProductVariant(createNextVariantDraft(product), [product])).toMatch(/completá/i);
    expect(variantProductName(variant)).toBe('Parlante · Rosa');
    expect(getVariantSiblings(product, [product, { ...product, id: 'p2' }, { ...product, id: 'p3', customFields: {} }])).toHaveLength(2);
  });
});
