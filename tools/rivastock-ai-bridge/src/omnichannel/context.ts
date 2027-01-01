import type { AgentHistoryMessage } from './types.ts';

const normalize = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const followup = /\b(mas|otro|otra|otros|otras|ese|esa|eso|este|esta|esto|anterior|primero|primera|segundo|segunda|tercero|tercera|ultimo|ultima|mismo|misma|y el|y la)\b/;
const generic = new Set(('y el la los las un una de del en con a al que cual cuales cuanto cuesta cuestan sale salen vale precio precios tiene tienen tenes hay ' +
  'mas otro otra otros otras ese esa eso este esta esto anterior primero primera segundo segunda tercero tercera ultimo ultima mismo misma ' +
  'azul azules rojo roja rojos rojas negro negra negros negras blanco blanca blancos blancas verde verdes rosa rosas amarillo amarilla amarillos amarillas gris grises violeta violetas por favor').split(' '));

// Preserve both the beginning (often the item) and the end (latest correction)
// when the retrieval service has a smaller budget than the model's turn.
export function boundedRetrieval(value:string):string{
  return value.length<=1500?value:value.slice(0,740)+'\n…\n'+value.slice(-750);
}
const continuationWords=new Set(('y si dale bueno perfecto por favor me lo la los las te podes podrias puedo podre pueden quiero quisiera tenes tienen tendra hay queda quedan cuanto cuesta sale es seria mandame enviame pasame retirar retiro envio disponible disponibilidad stock de del el un una en a ahora hoy al fin final todavia disponibles mandar mandarme mandarlo enviar enviarme enviarlo pasar buscar domicilio costo valor fijarte ver confirmar hacer hacemos precio').split(' '));
const continuationAction=/\b(disponible|disponibles|disponibilidad|stock|tenes|tienen|hay|queda|quedan|mandar|mandarme|mandarlo|mandame|enviar|enviarme|enviarlo|enviame|envio|retirar|retiro|pasar|buscar|cuesta|costo|precio)\b/;
// Use prior turns for referential questions while keeping a new product search independent.
export function contextualQuestion(question: string, history: AgentHistoryMessage[]): string {
  const normalized = normalize(question);
  const previousHistory = history.at(-1)?.role === 'customer' && normalize(history.at(-1)!.text.trim()) === normalized.trim()
    ? history.slice(0, -1) : history;
  const shortAnswer = /^[¡¿ ]*(si|dale|ok|okay|bueno|perfecto|listo|de acuerdo)[!.¿?¡ ]*$/.test(normalized);
  const address = /\d/.test(normalized) && (/\b(entre|calle|avenida|av|domicilio|esquina|piso|depto|departamento|nro|numero)\b/.test(normalized) || /^\s*\d/.test(normalized));
  const continuation=normalized.length<160 && continuationAction.test(normalized) && normalized.split(/[^a-z0-9]+/).filter(Boolean).every(word=>continuationWords.has(word));
  if (shortAnswer || address || continuation) {
    const recent = previousHistory.slice(-4).map(m => (m.role === 'customer' ? 'Cliente: ' : 'Comercio: ') + m.text.slice(0, 300));
    return boundedRetrieval(recent.length ? (question + '\nContexto de la conversación: ' + recent.join(' | ')) : question);
  }
  if (!followup.test(normalized)) return boundedRetrieval(question);
  const words = normalized.split(/[^a-z0-9]+/).filter(Boolean);
  if (words.some(w => !generic.has(w))) return boundedRetrieval(question);
  const previous = previousHistory.filter(m => m.role === 'customer' && m.text.trim()).slice(-2);
  if (!previous.length) return boundedRetrieval(question);
  const lastAnswer = [...previousHistory].reverse().find(m => m.role === 'assistant');
  const prior = previous.map(m => m.text.slice(0, 350)).join(' | ');
  return boundedRetrieval(question + '\nContexto anterior: ' + prior + (lastAnswer ? '\nRespuesta anterior: ' + lastAnswer.text.slice(0, 500) : ''));
}

