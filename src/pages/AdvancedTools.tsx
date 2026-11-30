import { ArrowRight, BookOpen, Sparkles, Zap } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useAuth } from '../AuthContext';
import { useBusinessPlan } from '../hooks/useBusinessPlan';
import { DISABLED_BUSINESS_MODULES } from '../lib/businessModules';
import { ADVANCED_TOOL_ITEMS, getVisibleNavigation } from '../lib/mobileNavigation';
import type { ModuleKey } from '../types';

const TOOL_PRESENTATION: Record<string, { icon: LucideIcon; description: string }> = {
  '/ia/conocimientos': {
    icon: BookOpen,
    description: 'Organizá y consultá la información de tu negocio.',
  },
  '/automatizaciones': {
    icon: Zap,
    description: 'Administrá tareas, conexiones y resultados.',
  },
  '/ia': {
    icon: Sparkles,
    description: 'Abrí tus chats y tareas asistidas.',
  },
};

export default function AdvancedTools() {
  const { isOwner, permissions } = useAuth();
  const { plan, loading, error, refresh } = useBusinessPlan();
  const read = Object.fromEntries(
    Object.entries(permissions).map(([module, value]) => [module, value.read]),
  ) as Partial<Record<ModuleKey, boolean>>;
  const tools = getVisibleNavigation(ADVANCED_TOOL_ITEMS, {
    read,
    businessModules: plan?.limits.modules ?? DISABLED_BUSINESS_MODULES,
    isOwner,
  });

  return (
    <main className="mx-auto w-full max-w-3xl space-y-6 text-[var(--ink)]">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Herramientas avanzadas</h1>
        <p className="mt-1 text-sm text-[var(--ink-muted)]">Encontrá en un solo lugar los accesos disponibles para tu negocio.</p>
      </header>

      {loading && !plan ? (
        <p role="status" className="border-y border-[var(--line)] py-5 text-sm text-[var(--ink-muted)]">Comprobando herramientas disponibles…</p>
      ) : error && !plan ? (
        <section role="alert" className="border-y border-[var(--line)] py-5">
          <p className="text-sm">No se pudieron comprobar tus herramientas avanzadas.</p>
          <button type="button" onClick={() => void refresh()} className="mt-3 min-h-11 rounded-lg border border-[var(--line)] px-4 text-sm font-semibold hover:bg-[var(--surface-muted)]">Reintentar</button>
        </section>
      ) : tools.length === 0 ? (
        <p className="border-y border-[var(--line)] py-5 text-sm text-[var(--ink-muted)]">No hay herramientas avanzadas habilitadas para este negocio.</p>
      ) : (
        <nav aria-label="Herramientas avanzadas" className="divide-y divide-[var(--line)] border-y border-[var(--line)]">
          {tools.map(tool => {
            const presentation = TOOL_PRESENTATION[tool.path];
            if (!presentation) return null;
            const Icon = presentation.icon;
            return (
              <Link key={tool.path} to={tool.path} className="group flex min-h-[76px] items-center gap-4 px-2 transition-colors hover:bg-[var(--surface-muted)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--brand)]">
                <span className="grid size-12 shrink-0 place-items-center rounded-lg bg-[var(--surface-muted)] text-[var(--brand-strong)]">
                  <Icon size={21} strokeWidth={1.8} aria-hidden="true" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-semibold">{tool.name}</span>
                  <span className="mt-0.5 block text-sm text-[var(--ink-muted)]">{presentation.description}</span>
                </span>
                <ArrowRight size={18} className="shrink-0 text-[var(--ink-muted)] transition-transform group-hover:translate-x-1" aria-hidden="true" />
              </Link>
            );
          })}
        </nav>
      )}
    </main>
  );
}
