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

export type AgentTextModel = 'qwen-0.6b' | 'qwen-1.7b';
export interface AgentHistoryMessage { role: 'customer' | 'assistant'; text: string }
export function agentTextModel(value: unknown): AgentTextModel {
  return value === 'qwen-1.7b' ? value : 'qwen-0.6b';
}
