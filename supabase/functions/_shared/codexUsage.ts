export type CodexUsageReport = {
  state: 'chatgpt' | 'signed_out' | 'api_key' | 'unavailable';
  email: string | null;
  plan: string | null;
  windows: Array<{ used_percent: number; window_minutes: number | null; resets_at: number | null }>;
  allowed: boolean | null;
};

export function parseCodexUsage(value: unknown): CodexUsageReport | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const r = value as Record<string, unknown>;
  if (r.state !== 'chatgpt' && r.state !== 'signed_out' && r.state !== 'api_key' && r.state !== 'unavailable') return null;
  if (r.email != null && (r.state !== 'chatgpt' || typeof r.email !== 'string' || r.email.length > 254
    || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(r.email))) return null;
  if (r.plan != null && (r.state !== 'chatgpt' || typeof r.plan !== 'string' || !/^[a-z0-9_]{1,48}$/.test(r.plan))) return null;
  if (r.allowed != null && typeof r.allowed !== 'boolean') return null;
  if (!Array.isArray(r.windows) || r.windows.length > 2 || (r.state !== 'chatgpt' && r.windows.length)) return null;
  const windows: CodexUsageReport['windows'] = [];
  for (const w of r.windows) {
    if (!w || typeof w !== 'object' || typeof w.used_percent !== 'number' || !Number.isFinite(w.used_percent)
      || w.used_percent < 0 || w.used_percent > 100) return null;
    if (w.window_minutes != null && (!Number.isSafeInteger(w.window_minutes) || w.window_minutes <= 0 || w.window_minutes > 525600)) return null;
    if (w.resets_at != null && (!Number.isSafeInteger(w.resets_at) || w.resets_at <= 0 || w.resets_at >= 4102444800)) return null;
    windows.push({ used_percent: w.used_percent, window_minutes: w.window_minutes ?? null, resets_at: w.resets_at ?? null });
  }
  return { state: r.state, email: (r.email as string | null) ?? null, plan: (r.plan as string | null) ?? null,
    windows, allowed: (r.allowed as boolean | null) ?? null };
}
