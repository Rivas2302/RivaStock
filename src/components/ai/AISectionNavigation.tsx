import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { Bot, BookOpen, MessageSquare, Users, ListChecks, Settings2, ChevronDown } from 'lucide-react';

export type AIHubView = 'chats' | 'tasks' | 'actions' | 'library' | 'memory' | 'connection';
export function getAIHubView(value: string | null): AIHubView {
  return value === 'tasks' || value === 'actions' || value === 'library' || value === 'memory' || value === 'connection' ? value : 'chats';
}
const base = '/ia/conocimientos';
export function aiSection(path: string, view: AIHubView) {
  if (path.startsWith(base)) {
    const page = path.slice(base.length).split('/').filter(Boolean)[0] ?? '';
    if (['ensenar','probar','aprendido','mejoras','atencion'].includes(page)) return 'attention';
    if (page === 'agentes') return 'agents';
    if (['automatizaciones','marketing'].includes(page)) return 'activity';
    if (page === 'admin') return 'settings';
    return 'knowledge';
  }
  if (view === 'tasks' || view === 'actions') return 'activity';
  if (view === 'library' || view === 'memory') return 'knowledge';
  if (view === 'connection') return 'settings';
  return 'chats';
}
export default function AISectionNavigation() {
  const { pathname } = useLocation();
  const [params] = useSearchParams();
  const selected = aiSection(pathname,getAIHubView(params.get('view')));
  const items = [
    { id:'chats', label:'Chats', to:'/ia', icon:MessageSquare },
    { id:'attention',label:'Atención',to:base+'/ensenar',icon:Bot },
    { id:'agents',label:'Agentes',to:base+'/agentes',icon:Users },
    { id:'knowledge',label:'Conocimientos',to:base,icon:BookOpen },
    { id:'activity',label:'Tareas',to:'/ia?view=tasks',icon:ListChecks },
    { id:'settings',label:'Configuración',to:'/ia?view=connection',icon:Settings2 },
  ];
  const linkClass = (active:boolean) => `inline-flex min-h-11 shrink-0 items-center gap-2 rounded-lg px-3.5 text-sm font-semibold transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--brand)] ${active?'bg-[var(--brand-soft)] text-[var(--brand)]':'text-[var(--ink-muted)] hover:bg-[var(--surface-muted)] hover:text-[var(--ink)]'}`;
  const primary = items.filter(item=>['chats','agents','knowledge'].includes(item.id));
  const secondary = items.filter(item=>!['chats','agents','knowledge'].includes(item.id));
  return <nav aria-label="Secciones de IA" className="flex flex-wrap gap-1 rounded-xl border border-[var(--line)] bg-[var(--surface)] p-1.5">
    {primary.map(({id,label,to,icon:Icon})=><Link key={id} to={to} aria-current={selected===id?'page':undefined} className={linkClass(selected===id)}>
      <Icon size={17} aria-hidden="true"/>{label}</Link>)}
    <details key={pathname + '?' + params.toString()} className="relative">
      <summary className={linkClass(secondary.some(item=>item.id===selected)) + ' cursor-pointer list-none'}>Más <ChevronDown size={15} aria-hidden="true"/></summary>
      <div className="absolute right-0 z-30 min-w-44 rounded-xl border border-[var(--line)] bg-[var(--surface)] p-1.5 shadow-lg">
        {secondary.map(({id,label,to,icon:Icon})=><Link key={id} to={to} aria-current={selected===id?'page':undefined}
          onClick={e=>e.currentTarget.closest('details')?.removeAttribute('open')} className={linkClass(selected===id) + ' w-full'}>
          <Icon size={17} aria-hidden="true"/>{label}</Link>)}
      </div>
    </details>
  </nav>;
}
export function AISectionTabs({items,active,label}:{items:{to:string;label:string}[];active:string;label:string}) {
  return <nav aria-label={label} className="flex gap-1 overflow-x-auto border-b border-[var(--line)]">
    {items.map(item=><Link key={item.to} to={item.to} aria-current={active===item.to?'page':undefined}
      className={`inline-flex min-h-11 shrink-0 items-center border-b-2 px-3 text-sm font-semibold ${active===item.to?'border-[var(--brand)] text-[var(--brand)]':'border-transparent text-[var(--ink-muted)] hover:text-[var(--ink)]'}`}>{item.label}</Link>)}
  </nav>;
}
