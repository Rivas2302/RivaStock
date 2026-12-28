import type { Product } from '../types';

// These keys live in the existing product metadata so every variant remains
// a normal inventory item for sales, holdings, barcodes and movements.
const keys = {
  groupId: '__rivastockVariantGroupId',
  name: '__rivastockVariantName',
  attribute: '__rivastockVariantAttribute',
  value: '__rivastockVariantValue',
} as const;

export interface ProductVariant {
  groupId: string;
  name: string;
  attribute: string;
  value: string;
}

type VariantCarrier = Pick<Product, 'customFields'>;

export function isVariantField(key: string): boolean {
  return Object.values(keys).some(value => value === key);
}

export function getProductVariant(product: VariantCarrier): ProductVariant | null {
  const fields = product.customFields ?? {};
  const read = (key: string) => typeof fields[key] === 'string' ? String(fields[key]).trim() : '';
  const groupId = read(keys.groupId);
  if (!groupId) return null;
  return { groupId, name: read(keys.name), attribute: read(keys.attribute), value: read(keys.value) };
}

export function withProductVariant<T extends VariantCarrier>(product: T, variant: ProductVariant | null): T {
  const fields = { ...product.customFields };
  for (const key of Object.values(keys)) delete fields[key];
  if (variant) {
    fields[keys.groupId] = variant.groupId;
    fields[keys.name] = variant.name;
    fields[keys.attribute] = variant.attribute;
    fields[keys.value] = variant.value;
  }
  return { ...product, customFields: fields };
}

export function variantProductName(variant: ProductVariant): string {
  return [variant.name.trim(), variant.value.trim()].filter(Boolean).join(' · ');
}

export function validateProductVariant(
  draft: Partial<Product>, products: Product[], editingId?: string,
): string | null {
  const variant = getProductVariant(draft);
  if (!variant) return null;
  if (!draft.name?.trim() || !variant.attribute || !variant.value) {
    return 'Completá el nombre del producto, el tipo y el valor de la variante.';
  }
  if (draft.name.trim().length > 160 || variant.attribute.length > 80 || variant.value.length > 80) {
    return 'El nombre admite hasta 160 caracteres y el tipo y valor hasta 80.';
  }
  const normalize = (value: string) => value.trim().toLocaleLowerCase('es-AR');
  if (products.some(product => {
    const other = getProductVariant(product);
    return product.id !== editingId && other?.groupId === variant.groupId
      && normalize(other.value) === normalize(variant.value);
  })) return 'Ya existe una variante con ese valor.';
  return null;
}

export function getVariantSiblings<T extends VariantCarrier & { id: string }>(product: T, products: T[]): T[] {
  const variant = getProductVariant(product);
  if (!variant) return [];
  return products.filter(item => getProductVariant(item)?.groupId === variant.groupId);
}

export function createNextVariantDraft(product: Product): Partial<Product> {
  const variant = getProductVariant(product);
  if (!variant) throw new Error('El producto no tiene una familia de variantes.');
  const now = new Date().toISOString();
  return withProductVariant({
    ...product,
    id: crypto.randomUUID(),
    name: variant.name,
    stock: 0,
    barcode: undefined,
    imageUrl: undefined,
    images: [],
    createdAt: now,
    updatedAt: now,
    qaPublishAllowed: false,
  }, { ...variant, value: '' });
}
