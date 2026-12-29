import type { CatalogBotProduct } from './types.ts';

const ignored = new Set(['hola','buenas','buenos','dias','tardes','noches','necesito','quiero','tenes','tienen','tengo','busco','para','precio','precios','cuanto','cuanta','cuestan','cuesta','sale','salen','barato','barata','baratos','baratas','economico','economica','economicos','disponible','disponibles','stock','favor','mostrar','mostrame','sobre','cual','cuales','pueden','podrias','podes','tenemos','producto','productos','alguno','alguna','gracias','consultar','consulta','gustaria','muchas']);
const normalize = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const words = (s: string) => normalize(s).split(/[^a-z0-9]+/).filter(w =>
  (w.length >= 4 || /^(?=.*[a-z])(?=.*\d)[a-z0-9]{2,12}$/.test(w)) && !ignored.has(w));
const sameWord = (a: string, b: string) => a === b || a + 's' === b || a + 'es' === b || b + 's' === a || b + 'es' === a;

// Only a complete, explicit price question for one exact sellable item is safe
// to answer without inference. Ambiguous names and variants go to the model.
export function exactCatalogPriceReply(question: string, products: CatalogBotProduct[]): string | null {
  const query = normalize(question).trim().replace(/^[¿¡]+|[?!¡.]+$/g, '').trim();
  const match = query.match(/^(?:cuanto (?:sale|cuesta|vale)|(?:cual es el |me (?:decis|pasas) el )?precio (?:de|del)) (.+)$/);
  if (!match) return null;
  const target = match[1].replace(/^(?:el|la|un|una) /, '').replace(/\s+/g, ' ');
  const matches = products.filter(product => {
    const name = normalize(product.name).trim().replace(/\s+/g, ' ');
    const value = product.variant && normalize(product.variant.value).trim().replace(/\s+/g, ' ');
    const fullName = value && !name.endsWith(' ' + value) && name !== value ? name + ' ' + value : name;
    return target === fullName;
  });
  if (matches.length !== 1) return null;
  const product = matches[0];
  if (!product.id || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(product.id)
    || product.availability !== 'in_stock' || typeof product.price !== 'number'
    || !Number.isFinite(product.price) || product.price < 0) return null;
  return `[[PRODUCTO:${product.id}]]`;
}

export function groundedQuickReply(question: string, products: CatalogBotProduct[], catalogReferences = false): string | null {
  const lines = question.split(/\n+/).map(s => s.trim()).filter(Boolean);
  if (!lines.length) return null;
  const greeting = (s: string) => /^(hola|buenas|buen dia|buenos dias|buenas tardes|buenas noches|que tal)[\s!¡?.¿]*$/.test(normalize(s).replace(/^[¡¿]+/, ''));
  let line = lines[lines.length - 1];
  if (greeting(line) && lines.length > 1) line = lines[lines.length - 2];
  if (/\b(garantia|garantias|envios?|entregas?|devoluciones?|cambios?|pedidos?|facturas?|pagos?|horarios?|abren|cierran|direccion|sucursales?)\b/.test(normalize(line))) return null;
  const queryWords = new Set(words(line));
  const matches = products.map(p => {
    const nameWords = new Set(words([p.name, p.variant?.value ?? ''].join(' ')));
    const score = [...nameWords].filter(w => [...queryWords].some(q => sameWord(w, q))).length;
    return { p, score };
  }).filter(x => x.score > 0);
  const productIntent = /\b(necesito|busco|quiero|tenes|tienen|hay|venden|precio|precios|cuanto|cuesta|cuestan|sale|salen|barat[oa]s?|economic[oa]s?|disponibles?|stock|opciones)\b/.test(normalize(line));
  if (matches.length && productIntent) {
    const cheap = /\b(barat[oa]s?|economic[oa]s?|menor precio|mas barato|mas barata)\b/.test(normalize(line));
    matches.sort((a,b) => b.score - a.score || (cheap ? (a.p.price ?? Infinity) - (b.p.price ?? Infinity) : 0) || a.p.name.localeCompare(b.p.name,'es'));
    const bestScore = matches[0].score;
    const selected = matches.filter(x => x.score === bestScore).slice(0, 12).map(x => x.p);
    if (catalogReferences && selected.some(p => !p.id || (p.price != null && (typeof p.price !== 'number'
      || !Number.isFinite(p.price) || p.price < 0)))) return null;
    const details = selected.map(p => {
      if (catalogReferences) return `• [[PRODUCTO:${p.id}]]`;
      const price = typeof p.price === 'number' && Number.isFinite(p.price) && p.price >= 0 ? ' · $ ' + p.price.toLocaleString('es-AR') : '';
      return '• ' + p.name + price + (p.availability === 'in_stock' ? ' (disponible)' : ' (sin disponibilidad inmediata)');
    });
    const prefix = 'Te puedo ofrecer estas opciones del catálogo:\n';
    const suffix = '\n¿Querés más detalles?';
    while (details.length > 1 && (prefix + details.join('\n') + suffix).length > 990) details.pop();
    return prefix + details.join('\n') + suffix;
  }
  if (greeting(lines[lines.length - 1])) return '¡Hola! ¿En qué te puedo ayudar?';
  return null;
}
