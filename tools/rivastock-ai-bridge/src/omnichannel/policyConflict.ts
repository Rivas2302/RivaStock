import type { CatalogBotSource } from './types.ts';

const subjects = ['cambio', 'garantia', 'envio', 'entrega', 'devolucion', 'pago'];
const normalize = (text: string) => text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
const subjectIn = (text: string, subject: string) => new RegExp(`\\b${subject}(?:s|es)?\\b`).test(normalize(text));

// Only compare unqualified, explicit periods for the same policy and unit.
export function conflictingPolicyNotice(question: string, sources: CatalogBotSource[]): string | null {
  const relevant = subjects.filter(subject => subjectIn(question, subject));
  if (relevant.length !== 1) return null;
  const subject = relevant[0];
  const periods = new Set<string>();
  for (const source of sources) {
    if (!subjectIn(source.section_path + ' ' + source.title, subject)) continue;
    for (const sentence of normalize(source.content).split(/[.!?\n]+/)) {
      const match = sentence.trim().match(/^el plazo(?: de (cambio|garantia|envio|entrega|devolucion|pago))? es de (\d{1,4}) (horas?|dias?|semanas?|mes(?:es)?|anos?)$/);
      if (!match || (match[1] && match[1] !== subject)) continue;
      const unit = match[3] === 'meses' ? 'mes' : match[3] === 'mes' ? 'mes' : match[3].replace(/s$/, '');
      periods.add(`${unit}:${Number(match[2])}`);
    }
  }
  const values = [...periods];
  if (!values.some(a => values.some(b => a !== b && a.split(':')[0] === b.split(':')[0]))) return null;
  return 'Hay información distinta sobre ese plazo. El comercio necesita confirmar cuál corresponde.';
}
