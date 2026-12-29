export interface ProviderUsage {
  input_tokens: number;
  cached_input_tokens: number;
  cache_write_input_tokens: number;
  output_tokens: number;
  reasoning_output_tokens: number;
}

// Only forward bounded numeric counters reported by the provider.
export function reportProviderUsage(value: unknown, report?: (usage: ProviderUsage) => void): void {
  if (!report || !value || typeof value !== 'object') return;
  const data = value as Record<string, unknown>;
  const keys = ['input_tokens', 'cached_input_tokens', 'cache_write_input_tokens', 'output_tokens', 'reasoning_output_tokens'] as const;
  if (keys.some(key => !Number.isSafeInteger(data[key]) || (data[key] as number) < 0)) return;
  const usage = Object.fromEntries(keys.map(key => [key, data[key]])) as unknown as ProviderUsage;
  try { report(usage); } catch { /* telemetry must not interrupt a turn */ }
}
