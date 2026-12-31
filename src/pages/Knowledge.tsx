import { lazyWithRetry } from '../lib/lazyWithRetry';
import { Loader2, Plus, Upload } from 'lucide-react';
import { Suspense, useState } from 'react';
import { Link, Navigate, Route, Routes, useLocation, useSearchParams } from 'react-router-dom';
import { useBusinessWriteAccess } from '../hooks/useBusinessWriteAccess';
import '../styles/knowledge.css';
import AISectionNavigation, { AISectionTabs, aiSection } from '../components/ai/AISectionNavigation';
const KnowledgePanel = lazyWithRetry('src/components/knowledge/KnowledgePanel.tsx', () => import('../components/knowledge/KnowledgePanel'));
const AgentTrainingPanel = lazyWithRetry('src/components/omnichannel/AgentTrainingPanel.tsx', () => import('../components/omnichannel/AgentTrainingPanel'));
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
  const { pathname } = useLocation();
  const section = aiSection(pathname,'chats');
  const base = '/ia/conocimientos';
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
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="page-heading text-2xl font-bold md:text-3xl">Centro de IA</h2>
        {section === 'knowledge' && <div className="flex flex-wrap gap-2">
          <Link aria-disabled={!canWrite} tabIndex={canWrite ? undefined : -1} onClick={(event) => { if (!canWrite) event.preventDefault(); }} to="/ia/conocimientos/nuevo" className={`inline-flex min-h-11 items-center gap-2 rounded-lg bg-[var(--action-bg)] px-3.5 text-sm font-bold text-[var(--action-ink)] ${!canWrite ? 'pointer-events-none opacity-50' : ''}`}><Plus size={16}/>Nuevo documento</Link>
          <button type="button" disabled={!canWrite} onClick={openUpload} className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3.5 text-sm font-bold disabled:opacity-50"><Upload size={16}/>Subir archivos</button>
        </div>}
      </header>
      <AISectionNavigation/>
      {section === 'attention' && <AISectionTabs label="Atención al cliente" active={pathname} items={[
        {to:base+'/ensenar',label:'Entrenar'}, {to:base+'/probar',label:'Probar conversación'}, {to:base+'/aprendido',label:'Enseñanzas vigentes'}, {to:base+'/atencion',label:'Configuración de atención'},
        ...(pathname.endsWith('/mejoras')?[{to:base+'/mejoras',label:'Correcciones pendientes'}]:[]),
      ]}/>}
      {section === 'knowledge' && <AISectionTabs label="Conocimientos" active={pathname.startsWith(base+'/doc/') || pathname===base+'/nuevo' ? base+'/biblioteca' : pathname} items={[
        {to:base,label:'Resumen'}, {to:base+'/biblioteca',label:'Documentos'}, {to:'/ia?view=library',label:'Skills'}, {to:'/ia?view=memory',label:'Memoria de chats internos'},
      ]}/>}
      {section === 'activity' && <AISectionTabs label="Actividad" active={pathname} items={[
        {to:'/ia?view=tasks',label:'Tareas'}, {to:'/ia?view=actions',label:'Acciones por revisar'}, {to:base+'/automatizaciones',label:'Automatizaciones'},
        ...(pathname.endsWith('/marketing')?[{to:base+'/marketing',label:'Borradores de producto'}]:[]),
      ]}/>}
      {section === 'settings' && <AISectionTabs label="Configuración" active={pathname} items={[
        {to:'/ia?view=connection',label:'Conexión del Bridge'}, {to:base+'/admin',label:'Administración de conocimientos'},
      ]}/>}
      <Routes>
        <Route index element={<div className="space-y-4">
          <h3 className="text-lg font-bold">Conocimientos del negocio</h3>
          <Suspense fallback={<KnowledgeLoader/>}><KnowledgePanel refreshKey={refreshKey}/></Suspense>
        </div>}/>
        <Route path="ensenar" element={canWrite
          ? <Suspense fallback={<KnowledgeLoader/>}>{suggestionId ? <TrainingFromSuggestion suggestionId={suggestionId}/> : <AgentTrainingChat/>}</Suspense>
          : <p role="alert">No tenés permiso para enseñar a la IA.</p>}/>
        <Route path="atencion" element={canWrite ? <Suspense fallback={<KnowledgeLoader/>}><AgentTrainingPanel/></Suspense> : <p role="alert">No tenés permiso para configurar la atención.</p>}/>
        <Route path="probar" element={canWrite ? <Suspense fallback={<KnowledgeLoader/>}><TeachingSimulator/></Suspense> : <p role="alert">No tenés permiso para probar enseñanzas.</p>}/>
        <Route path="automatizaciones" element={canWrite ? <Suspense fallback={<KnowledgeLoader/>}><div className="space-y-5"><InternalAutomations/><details className="rounded-xl border border-[var(--line)] p-4"><summary className="cursor-pointer text-sm font-semibold">Herramientas auxiliares</summary><Link to={base+'/marketing'} className="mt-3 inline-flex text-sm font-semibold text-[var(--brand)]">Borradores de imagen de producto (herramienta de composición)</Link></details></div></Suspense> : <p role="alert">No tenés permiso para administrar automatizaciones.</p>}/>
        <Route path="agentes" element={canWrite ? <Suspense fallback={<KnowledgeLoader/>}><InternalAgents/></Suspense> : <p role="alert">No tenés permiso para administrar agentes.</p>}/>
        <Route path="marketing" element={canWrite ? <Suspense fallback={<KnowledgeLoader/>}><MarketingDrafts/></Suspense> : <p role="alert">No tenés permiso para preparar borradores.</p>}/>
        <Route path="aprendido" element={canWrite ? <Suspense fallback={<KnowledgeLoader/>}><div className="space-y-6"><LearnedTeachings/><details className="rounded-xl border border-[var(--line)] p-4"><summary className="cursor-pointer text-sm font-semibold">Correcciones pendientes de revisar</summary><div className="pt-4"><LearningImprovements/></div></details></div></Suspense> : <p role="alert">No tenés permiso para revisar enseñanzas.</p>}/>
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
