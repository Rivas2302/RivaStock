import { useState } from 'react';
import { Link } from 'react-router-dom';
import { rpc } from '../../lib/omnichannel/api';

const reasons = [
  ['correcta', 'Fue útil'], ['corregir', 'Necesita corrección'], ['vencida', 'Información vencida'],
  ['derivar', 'Debía derivar'], ['no_responder', 'No debía responder'],
] as const;

export default function SuggestionFeedback({ suggestionId }: { suggestionId: string }) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  async function record(reason: string) {
    setBusy(true); setNotice('');
    try {
      await rpc('ai_suggestion_feedback_manage', { p_action: 'record', p_suggestion: suggestionId, p_reason: reason });
      setNotice('Valoración guardada.');
    } catch { setNotice('No se pudo guardar la valoración.'); }
    finally { setBusy(false); }
  }
  return <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
    <select aria-label="Valorar sugerencia" className="omni-field" disabled={busy} value=""
      onChange={e => void record(e.target.value)}>
      <option value="" disabled>Valorar respuesta</option>
      {reasons.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
    </select>
    <Link className="omni-button" to={`/ia/conocimientos/ensenar?sugerencia=${encodeURIComponent(suggestionId)}`}>Corregir en Enseñar</Link>
    {notice && <span role="status">{notice}</span>}
  </div>;
}
