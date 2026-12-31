// Approved rules are indivisible. Reject an oversized context rather than silently
// omitting a policy. Bytes are a transport budget, not a model token count.
export function mandatoryRules(rules: readonly string[] = [], maxBytes = 48_000): string[] {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 2) throw new Error('Presupuesto de contexto inválido.');
  if (rules.some(rule => typeof rule !== 'string' || !rule.trim() || rule.length > 1200)) {
    throw new Error('Hay una enseñanza aprobada inválida. Revisá las reglas antes de responder.');
  }
  const bytes = Buffer.byteLength(JSON.stringify(rules), 'utf8');
  if (bytes > maxBytes) {
    throw new Error('Las enseñanzas obligatorias exceden el presupuesto de contexto. Se requiere revisión.');
  }
  return [...rules];
}

export function selectContextItems<T>(items: readonly T[], remainingBytes: number): {
  selected: T[]; omitted: number; bytes: number;
} {
  if (!Number.isSafeInteger(remainingBytes) || remainingBytes < 2) throw new Error('Presupuesto de contexto inválido.');
  const selected: T[] = [];
  let bytes = 2;
  for (const item of items) {
    const size = Buffer.byteLength(JSON.stringify(item), 'utf8') + (selected.length ? 1 : 0);
    if (bytes + size <= remainingBytes) { selected.push(item); bytes += size; }
  }
  return { selected, omitted: items.length - selected.length, bytes };
}
