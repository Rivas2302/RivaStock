import type { AgentHistoryMessage } from './types.ts';

const normalize = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const followup = /\b(mas|otro|otra|otros|otras|ese|esa|eso|este|esta|esto|anterior|primero|primera|segundo|segunda|tercero|tercera|ultimo|ultima|mismo|misma|y el|y la)\b/;
const generic = new Set(('y el la los las un una de del en con a al que cual cuales cuanto cuesta cuestan sale salen vale precio precios tiene tienen tenes hay ' +
  'mas otro otra otros otras ese esa eso este esta esto anterior primero primera segundo segunda tercero tercera ultimo ultima mismo misma ' +
  'azul azules rojo roja rojos rojas negro negra negros negras blanco blanca blancos blancas verde verdes rosa rosas amarillo amarilla amarillos amarillas gris grises violeta violetas por favor').split(' '));

// Use prior turns for referential questions while keeping a new product search independent.
export function contextualQuestion(question: string, history: AgentHistoryMessage[]): string {
  const normalized = normalize(question);
  if (!followup.test(normalized)) return question;
  const words = normalized.split(/[^a-z0-9]+/).filter(Boolean);
  if (words.some(w => !generic.has(w))) return question;
  const previous = history.filter(m => m.role === 'customer' && m.text.trim()).slice(-2);
  if (!previous.length) return question;
  const lastAnswer = [...history].reverse().find(m => m.role === 'assistant');
  const prior = previous.map(m => m.text.slice(0, 350)).join(' | ');
  return (question + '\nContexto anterior: ' + prior + (lastAnswer ? '\nRespuesta anterior: ' + lastAnswer.text.slice(0, 500) : '')).slice(0, 1500);
}
