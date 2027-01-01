import { Suspense, useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import { lazyWithRetry } from '../../lib/lazyWithRetry';

const AgentTrainingChat=lazyWithRetry('src/components/omnichannel/AgentTrainingChat.tsx',()=>import('../omnichannel/AgentTrainingChat'));

export default function WorkspaceTrainingDialog({onClose}:{onClose:()=>void}) {
  const ref=useRef<HTMLDialogElement>(null);
  useEffect(()=>{
    const dialog=ref.current;
    if(dialog && !dialog.open)dialog.showModal();
  },[]);
  return <dialog ref={ref} onClose={onClose} aria-labelledby="workspace-training-title"
    className="m-auto max-h-[90dvh] w-[min(48rem,calc(100%-1.5rem))] overflow-y-auto rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-4 text-[var(--ink)] shadow-xl backdrop:bg-black/50 md:p-6">
    <header className="mb-4 flex items-start gap-3">
      <div className="flex-1"><h2 id="workspace-training-title" className="text-lg font-bold">Entrenar Atención</h2>
        <p className="mt-1 text-sm text-[var(--ink-muted)]">Prepará una corrección para Atención. Revisá y probá la propuesta antes de aprobarla.</p></div>
      <button type="button" onClick={onClose} aria-label="Cerrar entrenamiento" className="rounded-lg border border-[var(--line)] p-2"><X size={18}/></button>
    </header>
    <Suspense fallback={<p role="status">Cargando entrenamiento.</p>}><AgentTrainingChat/></Suspense>
  </dialog>;
}
