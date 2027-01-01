import { ArrowRight, Boxes, Sparkles, TrendingUp, Wallet } from 'lucide-react';
import './ai-workspace-refresh.css';

const suggestions = [
  { title: 'Analizar gastos', description: 'Revisá tus gastos', prompt: 'Ayudame a analizar los gastos del negocio. Pedime los datos que necesites.', icon: Wallet },
  { title: 'Consultar stock', description: 'Revisá el inventario', prompt: 'Consultá el stock disponible de mi negocio.', icon: Boxes },
  { title: 'Revisar ventas', description: 'Explorá la evolución', prompt: 'Ayudame a revisar las ventas del negocio. Pedime los datos que necesites.', icon: TrendingUp },
];

export default function AIChatWelcome({ canWrite, onSuggest }: { canWrite: boolean; onSuggest: (text: string) => void }) {
  return <div className="ai-chat-welcome">
    <span className="ai-chat-welcome-icon" aria-hidden="true"><Sparkles size={29} strokeWidth={1.7}/></span>
    <h2>¿En qué te ayudo hoy?</h2>
    <p>Consultá datos de tu negocio o empezá una tarea.</p>
    {canWrite && <div className="ai-chat-suggestions">{suggestions.map(({title, description, prompt, icon: Icon}) =>
      <button key={title} type="button" onClick={() => onSuggest(prompt)}>
        <Icon className="ai-chat-suggestion-icon" size={22} aria-hidden="true"/>
        <span><strong>{title}</strong><small>{description}</small></span>
        <ArrowRight className="ai-chat-suggestion-arrow" size={16} aria-hidden="true"/>
      </button>)}</div>}
  </div>;
}
