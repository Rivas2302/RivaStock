import { lazyWithRetry } from '../lib/lazyWithRetry';
import { Loader2, Sparkles, Upload } from 'lucide-react';
import { Suspense, useState } from 'react';
import { Link, Navigate, NavLink, Route, Routes, useSearchParams } from 'react-router-dom';
import { useBusinessWriteAccess } from '../hooks/useBusinessWriteAccess';
import '../styles/knowledge.css';
import KnowledgePanel from '../components/knowledge/KnowledgePanel';
const AgentTrainingChat = lazyWithRetry('src/components/omnichannel/AgentTrainingChat.tsx', () => import('../components/omnichannel/AgentTrainingChat'));
const TrainingFromSuggestion = lazyWithRetry('src/components/omnichannel/TrainingFromSuggestion.tsx', () => import('../components/omnichannel/TrainingFromSuggestion'));
const InternalAutomations = lazyWithRetry('src/components/omnichannel/InternalAutomations.tsx', () => import('../components/omnichannel/InternalAutomations'));
const InternalAgents = lazyWithRetry('src/components/omnichannel/InternalAgents.tsx', () => import('../components/omnichannel/InternalAgents'));
const TeachingSimulator = lazyWithRetry('src/components/omnichannel/TeachingSimulator.tsx', () => import('../components/omnichannel/TeachingSimulator'));
const LearnedTeachings = lazyWithRetry('src/components/omnichannel/LearnedTeachings.tsx', () => import('../components/omnichannel/LearnedTeachings'));
const LearningImprovements = lazyWithRetry('src/components/omnichannel/LearningImprovements.tsx', () => import('../components/omnichannel/LearningImprovements'));
const MarketingDrafts = lazyWithRetry('src/components/omnichannel/MarketingDrafts.tsx', () => import('../components/omnichannel/MarketingDrafts'));

const KnowledgeDocumentDetail = lazyWithRetry('src/components/knowledge/KnowledgeDocumentDetail.tsx', () => import('../components/knowledge/KnowledgeDocumentDetail'));
const KnowledgeAdmin = lazyWithRetry('src/components/knowledge/KnowledgeAdmin.tsx', () => import('../components/knowledge/KnowledgeAdmin'));
const KnowledgeLibrary = lazyWithRetry('src/components/knowledge/KnowledgeLibrary.tsx', () => import('../components/knowledge/KnowledgeLibrary'));
const UploadDialog = lazyWithRetry('src/components/knowledge/UploadDialog.tsx', () => import('../components/knowledge/UploadDialog'));
const KnowledgeEditorPage = lazyWithRetry('src/components/knowledge/KnowledgeEditorPage.tsx', () => import('../components/knowledge/KnowledgeEditorPage'));

function KnowledgeLoader() {
  return <div className="flex min-h-[40vh] items-center justify-center"><Loader2 className="animate-spin text-indigo-600" size={36}/></div>;
}

export default function Knowledge() {
  const { canWrite } = useBusinessWriteAccess();
  const [searchParams, setSearchParams] = useSearchParams();
  const [refreshKey, setRefreshKey] = useState(0);
  const uploadOpen = searchParams.get('upload') === '1';
  const suggestionId = searchParams.get('sugerencia');

  const openUpload = () => setSearchParams((current) => {
    const next = new URLSearchParams(current);
    next.set('upload', '1');
    return next;
  }, { replace: true });

  const closeUpload = () => setSearchParams((current) => {
    const next = new URLSearchParams(current);
    next.delete('upload');
    return next;
  }, { replace: true });

  return (
    <div className="mx-auto max-w-[1600px] space-y-5 text-[var(--ink)]">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="mb-1 flex items-center gap-2 text-[11px] font-bold uppercase tracking-[0.14em] text-[var(--brand)]"><Sparkles size={15}/>RivaStock AI</p>
          <h2 className="page-heading text-2xl font-bold md:text-3xl">Conocimientos</h2>
          <p className="mt-1 text-sm text-[var(--ink-muted)]">La base de conocimiento de tu negocio para la IA.</p>
          <Link to="/ia" className="mt-3 inline-flex text-sm font-semibold text-[var(--brand)] hover:underline">← IA</Link>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link aria-disabled={!canWrite} tabIndex={canWrite ? undefined : -1} onClick={(event) => { if (!canWrite) event.preventDefault(); }} to="/ia/conocimientos/nuevo" className={`inline-flex items-center gap-2 rounded-lg bg-[var(--action-bg)] px-3.5 py-2.5 text-sm font-bold text-[var(--action-ink)] shadow-sm ${!canWrite ? 'pointer-events-none opacity-50' : ''}`}><Sparkles size={16}/>Nuevo documento</Link>
          <button type="button" disabled={!canWrite} onClick={openUpload} className="inline-flex items-center gap-2 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3.5 py-2.5 text-sm font-bold shadow-sm disabled:opacity-50"><Upload size={16}/>Subir archivos</button>
        </div>
      </header>

      <nav className="flex gap-1 overflow-x-auto border-b border-[var(--line)]" aria-label="Secciones de Conocimientos">
        {[
          { to: '.', label: 'Panel', end: true },
          { to: 'ensenar', label: 'Enseñar', end: false },
          { to: 'probar', label: 'Probar', end: false },
          { to: 'aprendido', label: 'Lo aprendido', end: false },
          { to: 'agentes', label: 'Agentes', end: false },
          { to: 'marketing', label: 'Marketing', end: false },
          { to: 'automatizaciones', label: 'Automatizaciones', end: false },
          { to: 'mejoras', label: 'Mejoras', end: false },
          { to: 'biblioteca', label: 'Biblioteca', end: false },
          { to: 'admin', label: 'Administración', end: false },
        ].map(({ to, label, end }) => (
          <NavLink key={to} to={to} end={end} className={({ isActive }) => `inline-flex shrink-0 items-center border-b-2 px-4 py-3 text-sm font-semibold transition-colors ${isActive ? 'border-[var(--brand)] text-[var(--brand)]' : 'border-transparent text-[var(--ink-muted)] hover:text-[var(--ink)]'}`}>
            {label}
          </NavLink>
        ))}
      </nav>

      <Routes>
        <Route index element={<div className="space-y-4">
          {canWrite && <Link to="ensenar" className="inline-flex rounded-lg bg-[var(--action-bg)] px-4 py-3 text-sm font-bold text-[var(--action-ink)]">Enseñar por conversación</Link>}
          <KnowledgePanel refreshKey={refreshKey}/>
        </div>}/>
        <Route path="ensenar" element={canWrite
          ? <Suspense fallback={<KnowledgeLoader/>}>{suggestionId ? <TrainingFromSuggestion suggestionId={suggestionId}/> : <AgentTrainingChat/>}</Suspense>
          : <p role="alert">No tenés permiso para enseñar a la IA.</p>}/>
        <Route path="probar" element={canWrite ? <Suspense fallback={<KnowledgeLoader/>}><TeachingSimulator/></Suspense> : <p role="alert">No tenés permiso para probar enseñanzas.</p>}/>
        <Route path="automatizaciones" element={canWrite ? <Suspense fallback={<KnowledgeLoader/>}><InternalAutomations/></Suspense> : <p role="alert">No tenés permiso para administrar automatizaciones.</p>}/>
        <Route path="agentes" element={canWrite ? <Suspense fallback={<KnowledgeLoader/>}><InternalAgents/></Suspense> : <p role="alert">No tenés permiso para administrar agentes.</p>}/>
        <Route path="marketing" element={canWrite ? <Suspense fallback={<KnowledgeLoader/>}><MarketingDrafts/></Suspense> : <p role="alert">No tenés permiso para preparar borradores.</p>}/>
        <Route path="aprendido" element={canWrite ? <Suspense fallback={<KnowledgeLoader/>}><LearnedTeachings/></Suspense> : <p role="alert">No tenés permiso para revisar enseñanzas.</p>}/>
        <Route path="mejoras" element={canWrite ? <Suspense fallback={<KnowledgeLoader/>}><LearningImprovements/></Suspense> : <p role="alert">No tenés permiso para revisar mejoras.</p>}/>
        <Route path="biblioteca" element={<Suspense fallback={<KnowledgeLoader/>}><KnowledgeLibrary refreshKey={refreshKey}/></Suspense>}/>
        <Route path="nuevo" element={<Suspense fallback={<KnowledgeLoader/>}><KnowledgeEditorPage mode="create"/></Suspense>}/>
        <Route path="doc/:documentId/editar" element={<Suspense fallback={<KnowledgeLoader/>}><KnowledgeEditorPage mode="edit"/></Suspense>}/>
        <Route path="doc/:documentId" element={<Suspense fallback={<KnowledgeLoader/>}><KnowledgeDocumentDetail/></Suspense>}/>
        <Route path="admin" element={<Suspense fallback={<KnowledgeLoader/>}><KnowledgeAdmin/></Suspense>}/>
        <Route path="*" element={<Navigate to="/ia/conocimientos" replace/>}/>
      </Routes>
      {uploadOpen && canWrite && <Suspense fallback={<KnowledgeLoader/>}><UploadDialog isOpen onClose={closeUpload} initialFolderId={searchParams.get('folder')} onUploaded={() => setRefreshKey((value) => value + 1)}/></Suspense>}
    </div>
  );
}
