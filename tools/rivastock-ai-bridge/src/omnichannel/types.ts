export interface CatalogBotSource {
  title: string;
  section_path: string;
  content: string;
}

export interface CatalogBotProduct {
  name: string;
  category: string;
  description: string;
  availability: 'in_stock' | 'out_of_stock';
  price: number | null;
}
