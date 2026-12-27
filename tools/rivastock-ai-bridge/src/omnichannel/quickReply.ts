import type { CatalogBotProduct } from './types.ts';

const ignored = new Set(['hola','buenas','buenos','dias','tardes','noches','necesito','quiero','tenes','tienen','tengo','busco','para','precio','precios','cuanto','cuanta','cuestan','cuesta','sale','salen','barato','barata','baratos','baratas','economico','economica','economicos','disponible','disponibles','stock','favor','mostrar','mostrame','sobre','cual','cuales','pueden','podrias','podes','tenemos','producto','productos','alguno','alguna','gracias','consultar','consulta','gustaria','muchas']);
const normalize = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const words = (s: string) => normalize(s).split(/[^a-z0-9]+/).filter(w => w.length >= 4 && !ignored.has(w)).map(w => w.replace(/s$/, ''));

export function groundedQuickReply(question: string, products: CatalogBotProduct[]): string | null {
  const lines = question.split(/\n+/).map(s => s.trim()).filter(Boolean);
  if (!lines.length) return null;
  const greeting = (s: string) => /^(hola|buenas|buen dia|buenos dias|buenas tardes|buenas noches|que tal)[\s!¡?.¿]*$/.test(normalize(s).replace(/^[¡¿]+/, ''));
  let line = lines[lines.length - 1];
  if (greeting(line) && lines.length > 1) line = lines[lines.length - 2];
  const queryWords = new Set(words(line));
  const matches = products.map(p => {
    const nameWords = new Set(words(p.name));
    const score = [...nameWords].filter(w => queryWords.has(w)).length;
    return { p, score };
  }).filter(x => x.score > 0);
  const productIntent = /\b(necesito|busco|quiero|tenes|tienen|hay|venden|precio|precios|cuanto|cuesta|cuestan|sale|salen|barat[oa]s?|economic[oa]s?|disponibles?|stock|opciones)\b/.test(normalize(line));
  if (matches.length && productIntent) {
    const cheap = /\b(barat[oa]s?|economic[oa]s?|menor precio|mas barato|mas barata)\b/.test(normalize(line));
    matches.sort((a,b) => b.score - a.score || (cheap ? (a.p.price ?? Infinity) - (b.p.price ?? Infinity) : 0) || a.p.name.localeCompare(b.p.name,'es'));
    const bestScore = matches[0].score;
    const selected = matches.filter(x => x.score === bestScore).slice(0, 3).map(x => x.p);
    const details = selected.map(p => {
      const price = typeof p.price === 'number' && Number.isFinite(p.price) && p.price >= 0 ? ' · $ ' + p.price.toLocaleString('es-AR') : '';
      return '• ' + p.name + price + (p.availability === 'in_stock' ? ' (disponible)' : ' (sin disponibilidad inmediata)');
    });
    return 'Te puedo ofrecer estas opciones del catálogo:\n' + details.join('\n') + '\n¿Querés más detalles?';
  }
  if (greeting(lines[lines.length - 1])) return '¡Hola! ¿En qué te puedo ayudar?';
  return null;
}
