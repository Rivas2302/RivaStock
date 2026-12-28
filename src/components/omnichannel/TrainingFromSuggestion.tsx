import { useEffect, useState } from 'react';
import { rpc } from '../../lib/omnichannel/api';
import AgentTrainingChat from './AgentTrainingChat';

export default function TrainingFromSuggestion({ suggestionId }: { suggestionId: string }) {
  const [context, setContext] = useState<{ id: string; answer: string | null } | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    let active = true;
    setContext(null); setError(false);
    void rpc<{ answer: string | null }>('ai_suggestion_feedback_manage', { p_action: 'context', p_suggestion: suggestionId })
      .then(value => { if (active) setContext({ id: suggestionId, answer: value.answer }); })
      .catch(() => { if (active) setError(true); });
    return () => { active = false; };
  }, [suggestionId]);
  if (error) return <p role="alert">No se pudo recuperar la sugerencia seleccionada.</p>;
  if (!context || context.id !== suggestionId) return <p role="status">Cargando sugerencia…</p>;
  return <AgentTrainingChat key={context.id} sourceSuggestionId={context.id} initialMessage={context.answer
    ? `Quiero corregir esta respuesta sugerida: ${context.answer.slice(0, 1100)}` : ''}/>;
}
