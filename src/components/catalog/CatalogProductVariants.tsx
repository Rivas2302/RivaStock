import type { PublicCatalogProduct } from '../../types';
import { getProductVariant, getVariantSiblings } from '../../lib/productVariants';

interface Props {
  product: PublicCatalogProduct;
  products: PublicCatalogProduct[];
  onSelect: (product: PublicCatalogProduct) => void;
}

export default function CatalogProductVariants({ product, products, onSelect }: Props) {
  const variant = getProductVariant(product);
  const siblings = getVariantSiblings(product, products);
  if (!variant || siblings.length < 2) return null;
  return <fieldset className="space-y-2">
    <legend className="text-sm font-semibold">{variant.attribute}</legend>
    <div className="flex flex-wrap gap-2">
      {siblings.map(item => {
        const label = getProductVariant(item)?.value || item.name;
        return <button key={item.id} type="button" aria-pressed={item.id === product.id}
          onClick={() => { if (item.id !== product.id) onSelect(item); }}
          className={`min-h-11 rounded-xl border px-3 text-sm font-semibold ${item.id === product.id
            ? 'border-indigo-600 bg-indigo-600 text-white'
            : 'border-slate-300 dark:border-slate-600'}`}>
          {label}{item.availability === 'out_of_stock' && ' · Sin stock'}
        </button>;
      })}
    </div>
  </fieldset>;
}
