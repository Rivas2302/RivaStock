export interface CatalogBotSource {
  title: string;
  section_path: string;
  content: string;
}
export interface CatalogBotSkill {
  document_id:string; version_id:string; revision:string; title:string; description:string; steps:string;
}

export interface CatalogBotProduct {
  name: string;
  category: string;
  description: string;
  availability: 'in_stock' | 'out_of_stock';
  price: number | null;
}

export type AgentTextModel = 'qwen-0.6b' | 'qwen-1.7b' | 'codex-luna' | 'codex-sol' | 'codex-astra';
export type CodexAgentModel = Extract<AgentTextModel, `codex-${string}`>;
export interface AgentHistoryMessage { role: 'customer' | 'assistant'; text: string }
export function agentTextModel(value: unknown): AgentTextModel {
  return value === 'qwen-0.6b' || value === 'qwen-1.7b' || value === 'codex-sol' || value === 'codex-astra' ? value : 'codex-luna';
}
