import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { AuthProvider, useAuth } from '../../src/AuthContext';
import { BusinessPlanProvider } from '../../src/hooks/useBusinessPlan';
import AIChatActionProposalCard from '../../src/components/ai/AIChatActionProposalCard';
import type { AIChatActionRequest } from '../../src/lib/aiActions';
import '../../src/index.css';

function Review() {
  const { loading } = useAuth();
  if (loading) return <p>Cargando cuenta de prueba…</p>;
  const requestId = new URLSearchParams(location.search).get('request');
  if (requestId) return <main className="mx-auto max-w-3xl p-3"><AIChatActionProposalCard requestId={requestId}/></main>;
  const expires = new URLSearchParams(location.search).has('expire');
  const request: AIChatActionRequest = {
    id: '30000000-0000-4000-8000-000000000001', action_key: 'product.update', source: 'internal',
    params: {}, draft_content: { summary: 'Cambiar el nombre del producto.', before: { nombre: 'Cámara A' }, after: { nombre: 'Cámara B' } },
    status: 'pending', result: null, undo: null, executed_at: null, error: null,
    created_at: new Date().toISOString(), expires_at: new Date(Date.now() + (expires ? 1200 : 1800000)).toISOString(),
  };
  return <main className="mx-auto max-w-3xl p-3"><AIChatActionProposalCard request={request}/></main>;
}

createRoot(document.getElementById('root')!).render(
  <BrowserRouter><AuthProvider><BusinessPlanProvider><Review /></BusinessPlanProvider></AuthProvider></BrowserRouter>,
);
