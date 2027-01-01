import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';

export function decodeCopy(value) {
  if (value === '\\N') return null;
  return value.replace(/\\(x[0-9a-fA-F]{1,2}|[0-7]{1,3}|.)/g, (_, esc) => {
    if (esc[0] === 'x' && esc.length > 1) return String.fromCharCode(parseInt(esc.slice(1), 16));
    if (/^[0-7]+$/.test(esc)) return String.fromCharCode(parseInt(esc, 8));
    return ({ b:'\b', f:'\f', n:'\n', r:'\r', t:'\t', v:'\v' })[esc] ?? esc;
  });
}

export function redact(text) {
  return text.replace(/https?:\/\/\S+|[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi, '[contacto]')
    .replace(/(?:\+?\d[\d ()-]{6,}\d)/g, '[numero]').slice(0, 400);
}

export async function readReplayCases(path, limit = 4) {
  const lines = createInterface({ input: createReadStream(path, { encoding:'utf8' }), crlfDelay:Infinity });
  const conversations = new Map();
  let columns = null, reading = false, owner = null, found = false;
  for await (const line of lines) {
    if (!reading) {
      const match = /^COPY (?:public|"public")\.(?:omni_messages|"omni_messages") \(([^)]+)\) FROM stdin;$/.exec(line);
      if (!match) continue;
      columns = match[1].split(',').map(x => x.trim().replace(/^"|"$/g, ''));
      for (const key of ['owner_uid','conversation_id','direction','body','occurred_at','status']) {
        if (!columns.includes(key)) throw new Error('Faltan columnas del historial.');
      }
      reading = true; found = true; continue;
    }
    if (line === '\\.') break;
    const cells = line.split('\t').map(decodeCopy);
    const row = Object.fromEntries(columns.map((key, i) => [key, cells[i]]));
    if (!row.owner_uid || !row.conversation_id) continue;
    if (owner && owner !== row.owner_uid) throw new Error('El respaldo contiene mas de un negocio. Se requiere seleccionar el propietario.');
    owner = row.owner_uid;
    if (!['incoming','outgoing'].includes(row.direction) || row.status === 'deleted' || !row.body) continue;
    if (!conversations.has(row.conversation_id) && conversations.size >= 5000) continue;
    const messages = conversations.get(row.conversation_id) ?? [];
    const time = Date.parse(row.occurred_at);
    if (!Number.isFinite(time)) continue;
    messages.push({ role:row.direction === 'incoming' ? 'customer' : 'assistant', text:redact(row.body), time });
    messages.sort((a,b) => a.time-b.time);
    conversations.set(row.conversation_id, messages.slice(-12));
  }
  if (!found) throw new Error('No se encontro omni_messages en el respaldo.');
  return [...conversations.values()].map(messages => {
    for (let i = messages.length - 1; i >= 2; i--) {
      if (messages[i].role === 'customer' && /env[ií]o|entreg|mand|traer|retir|lleva/i.test(messages[i].text)
        && messages.slice(0,i).some(m => m.role === 'customer')) return messages.slice(0,i+1);
    }
    return null;
  }).filter(Boolean).sort((a,b) => b.at(-1).time-a.at(-1).time).slice(0, limit).map(messages => ({
    question:messages.at(-1).text,
    history:messages.slice(0,-1).map(({role,text}) => ({role,text})),
  }));
}
