import { useEffect, useState } from 'react';
import { Archive, ChevronDown, Folder, MoreHorizontal, Plus, Search, Star, Trash2 } from 'lucide-react';
import { listWorkspaceChats, organizeWorkspaceChat, type WorkspaceAgent, type WorkspaceChat } from '../../lib/aiWorkspaceChats';
import { renameAIChat } from '../../lib/aiBridge';

const field = 'min-h-10 w-full rounded-lg border border-[var(--line)] bg-[var(--surface-raised)] px-3 text-sm text-[var(--ink)]';
const action = 'block w-full rounded-md px-3 py-2 text-left text-sm hover:bg-[var(--surface-muted)] disabled:opacity-50';

export default function AIWorkspaceChatList({selectedId, agents, canWrite, revision, onOpen, onNew, onDelete, mobile = false}: {
  selectedId: string | null; agents: WorkspaceAgent[]; canWrite: boolean; revision: number;
  onOpen: (id:string) => void; onNew: () => void; onDelete: (chat:WorkspaceChat) => void; mobile?: boolean;
}) {
  const [search,setSearch] = useState('');
  const [agent,setAgent] = useState('');
  const [project,setProject] = useState('');
  const [archived,setArchived] = useState(false);
  const [chats,setChats] = useState<WorkspaceChat[]>([]);
  const [projects,setProjects] = useState<string[]>([]);
  const [next,setNext] = useState<number|null>(null);
  const [loading,setLoading] = useState(true);
  const [error,setError] = useState('');
  const [refresh,setRefresh] = useState(0);
  const [editing,setEditing] = useState<{chat:WorkspaceChat;kind:'title'|'project';value:string}|null>(null);
  const [busy,setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    setLoading(true);
    const timer = window.setTimeout(() => {
      void listWorkspaceChats({search,agent:agent||null,project:project||null,archived}).then(page => {
        if (live) {setChats(page.chats);setProjects(page.projects??[]);setNext(page.has_more?page.next_offset:null);setError('');}
      }).catch(e => {if(live)setError(e instanceof Error?e.message:'No se pudieron cargar los chats.');})
        .finally(() => {if(live)setLoading(false);});
    }, search ? 180 : 0);
    return () => {live=false;window.clearTimeout(timer);};
  }, [search,agent,project,archived,revision,refresh]);
  async function change(chat:WorkspaceChat, patch:Partial<Pick<WorkspaceChat,'pinned'|'archived'|'project'>>) {
    setBusy(true);setError('');
    try {await organizeWorkspaceChat(chat,patch);setRefresh(n=>n+1);}
    catch(e){setError(e instanceof Error?e.message:'No se pudo organizar el chat.');}
    finally{setBusy(false);}
  }
  async function saveEdit() {
    if(!editing)return;
    setBusy(true);setError('');
    try {
      if(editing.kind==='title') await renameAIChat(editing.chat.id,editing.value);
      else await organizeWorkspaceChat(editing.chat,{project:editing.value.trim()||null});
      setEditing(null);setRefresh(n=>n+1);
    } catch(e){setError(e instanceof Error?e.message:'No se pudo guardar.');}
    finally{setBusy(false);}
  }
  async function loadMore() {
    if(next===null || busy)return;
    setBusy(true);
    try {const page=await listWorkspaceChats({search,agent:agent||null,project:project||null,archived,offset:next});
      setChats(old=>[...new Map([...old,...page.chats].map(c=>[c.id,c])).values()]);
      setNext(page.has_more?page.next_offset:null);
    } catch(e){setError(e instanceof Error?e.message:'No se pudieron cargar más chats.');}
    finally{setBusy(false);}
  }
  return <aside aria-label="Conversaciones" data-ai-chat-list="" className={mobile?'space-y-3':'flex min-h-0 flex-col gap-3 border-r border-[var(--line)] p-3'}>
    {!mobile && <button type="button" onClick={onNew} disabled={!canWrite} className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-lg bg-[var(--action-bg)] px-3 text-sm font-semibold text-[var(--action-ink)] disabled:opacity-50"><Plus size={17}/>Nuevo chat</button>}
    <label className="relative block"><span className="sr-only">Buscar chats</span><Search size={16} className="pointer-events-none absolute left-3 top-3 text-[var(--ink-muted)]"/>
      <input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Buscar chats" className={field+' pl-9'} /></label>
    <details className="ai-chat-list-filters"><summary><span>Filtros</span><ChevronDown size={15} aria-hidden="true"/></summary><div className="space-y-2 pt-2">
    <label className="block"><span className="sr-only">Filtrar por agente</span><select className={field} value={agent} onChange={e=>setAgent(e.target.value)}>
      <option value="">Todos los agentes</option>{agents.filter(a=>a.status==='active').map(a=><option key={a.id} value={a.id}>{a.name}</option>)}
    </select></label>
    <label className="block"><span className="sr-only">Filtrar por proyecto</span><select className={field} value={project} onChange={e=>setProject(e.target.value)}>
      <option value="">Todos los proyectos</option>{[...new Set([...projects,...(project?[project]:[])])].map(p=><option key={p} value={p}>{p}</option>)}
    </select></label>
    </div></details>
    <button type="button" onClick={()=>setArchived(v=>!v)} aria-pressed={archived} className="inline-flex min-h-9 items-center gap-2 text-sm font-semibold text-[var(--ink-muted)]"><Archive size={15}/>{archived?'Ver recientes':'Ver archivados'}</button>
    <div className="min-h-0 flex-1 space-y-1 overflow-y-auto" aria-busy={loading}>
      {error&&<p role="alert" className="text-sm text-[var(--danger-ink)]">{error} <button className="underline" onClick={()=>setRefresh(n=>n+1)}>Reintentar</button></p>}
      {loading?<p role="status" className="text-sm text-[var(--ink-muted)]">Cargando chats.</p>:!chats.length?<p className="text-sm text-[var(--ink-muted)]">No hay conversaciones para mostrar.</p>:chats.map(chat=>
        <div key={chat.id} className={'flex items-start rounded-lg '+(selectedId===chat.id?'bg-[var(--brand-soft)]':'hover:bg-[var(--surface-muted)]')}>
          <button type="button" onClick={()=>onOpen(chat.id)} aria-current={selectedId===chat.id?'page':undefined} className="min-w-0 flex-1 px-3 py-2.5 text-left">
            <span className="flex items-center gap-1.5 truncate text-sm font-semibold">{chat.pinned&&<Star size={13}/>}<span className="truncate">{chat.title}</span></span>
            <span className="mt-1 block truncate text-xs text-[var(--ink-muted)]">{chat.agent_name??'Chat general'}{chat.has_pending_job?' · En cola':''}</span>
            {chat.project&&<span className="mt-1 flex items-center gap-1 text-xs text-[var(--ink-muted)]"><Folder size={12}/>{chat.project}</span>}
          </button>
          <details className="relative"><summary aria-label={'Opciones de '+chat.title} className="cursor-pointer list-none p-2 text-[var(--ink-muted)]"><MoreHorizontal size={17}/></summary>
            <div className="absolute right-0 z-20 w-44 rounded-lg border border-[var(--line)] bg-[var(--surface)] p-1 shadow-lg" onClick={e=>e.currentTarget.closest('details')?.removeAttribute('open')}>
              <button className={action} disabled={!canWrite||busy} onClick={()=>setEditing({chat,kind:'title',value:chat.title})}>Renombrar</button>
              <button className={action} disabled={!canWrite||busy} onClick={()=>void change(chat,{pinned:!chat.pinned})}>{chat.pinned?'Desfijar':'Fijar'}</button>
              <button className={action} disabled={!canWrite||busy} onClick={()=>setEditing({chat,kind:'project',value:chat.project??''})}>Mover a proyecto</button>
              <button className={action} disabled={!canWrite||busy} onClick={()=>void change(chat,{archived:!chat.archived})}>{chat.archived?'Recuperar':'Archivar'}</button>
              <button className={action+' text-[var(--danger-ink)]'} disabled={!canWrite||chat.has_pending_job} onClick={()=>onDelete(chat)}><Trash2 size={14} className="mr-1 inline"/>Eliminar</button>
            </div>
          </details>
        </div>)}
      {next!==null&&<button className={action} disabled={busy} onClick={()=>void loadMore()}>Cargar más</button>}
    </div>
    {editing&&<form className="space-y-2 rounded-lg border border-[var(--line)] p-3" onSubmit={e=>{e.preventDefault();void saveEdit();}}>
      <label className="block text-sm font-semibold">{editing.kind==='title'?'Nombre del chat':'Proyecto'}<input className={field} maxLength={80} required={editing.kind==='title'} value={editing.value} onChange={e=>setEditing({...editing,value:e.target.value})}/></label>
      <div className="flex gap-2"><button className={action} disabled={busy}>Guardar</button><button type="button" className={action} onClick={()=>setEditing(null)}>Cancelar</button></div>
    </form>}
  </aside>;
}
