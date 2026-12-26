import { useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowDownCircle, BarChart3, Building2, Calculator, ClipboardList, FileText, Globe, History, Tag,
  Images, LayoutDashboard, LogOut, MessagesSquare, Package, ScanLine, Settings, ShoppingCart,
  Truck, Users, Wallet, Search, X, Wrench,
} from 'lucide-react';
import type { ModuleKey, PermissionMatrix } from '../types';
import type { BusinessModuleKey } from '../lib/businessPlan';
import { cn } from '../lib/utils';
import { ADVANCED_TOOL_ITEMS, DESKTOP_NAVIGATION_GROUPS, getMobilePrimaryItems, getQuickActions, getVisibleNavigation, isAdvancedToolPath, matchesMobileNavigationSearch, NAVIGATION_GROUPS } from '../lib/mobileNavigation';
import MobileNavigation from './MobileNavigation';

interface NavItem {
  name: string;
  path: string;
  icon: typeof LayoutDashboard;
  module: ModuleKey | null;
  businessModule?: BusinessModuleKey;
  ownerOnly?: boolean;
  desktopOnly?: boolean;
  searchTerms?: string[];
}

const NAV_ITEMS: NavItem[] = [
  { name: 'Inicio', path: '/', icon: LayoutDashboard, module: null },
  { name: 'Consulta rápida', path: '/consulta-rapida', icon: ScanLine, module: 'stock', businessModule: 'quickPrice' },
  { name: 'Stock', path: '/stock', icon: Package, module: 'stock', businessModule: 'stock' },
  { name: 'Catálogo online', path: '/catalogo-online', icon: Globe, module: 'config' },
  { name: 'Buscar y enviar', path: '/fotos', icon: Images, module: 'stock', businessModule: 'sendPhotos' },
  { name: 'Ventas', path: '/ventas', icon: ShoppingCart, module: 'ventas', businessModule: 'sales' },
  { name: 'Reportes', path: '/reportes', icon: BarChart3, module: 'ventas', businessModule: 'reports' },
  { name: 'Presupuestos', path: '/presupuestos', icon: FileText, module: 'presupuestos', businessModule: 'quotes' },
  { name: 'Clientes', path: '/clientes', icon: Users, module: 'clientes', businessModule: 'customers' },
  { name: 'Proveedores', path: '/proveedores', icon: Building2, module: 'proveedores', businessModule: 'suppliers' },
  { name: 'Revendedores', path: '/revendedores', icon: Users, module: 'stock', businessModule: 'resellers' },
  { name: 'Súper ofertas', path: '/super-ofertas', icon: Tag, module: 'stock', businessModule: 'resellers' },
  { name: 'Compras a proveedores', path: '/compras', icon: Truck, module: 'proveedores', businessModule: 'supplierOrders' },
  { name: 'Ingresos de mercadería', path: '/ingresos', icon: ArrowDownCircle, module: 'ingresos', businessModule: 'intake' },
  { name: 'Flujo de Caja', path: '/caja', icon: Wallet, module: 'caja', businessModule: 'cash' },
  { name: 'Bandeja omnicanal', path: '/omnichannel', icon: MessagesSquare, module: 'pedidos', businessModule: 'orders' },
  { name: 'Pedidos', path: '/pedidos', icon: ClipboardList, module: 'pedidos', businessModule: 'orders' },
  { name: 'Calculadora', path: '/calculadora', icon: Calculator, module: null, businessModule: 'calculator' },
  { name: 'Trazabilidad', path: '/trazabilidad', icon: History, module: 'config', businessModule: 'traceability' },
  { name: 'Configuración', path: '/config', icon: Settings, module: 'config' },
];

const ADVANCED_TOOLS_NAV_ITEM: NavItem = {
  name: 'Herramientas avanzadas',
  path: '/herramientas-avanzadas',
  icon: Wrench,
  module: null,
};

interface AppNavigationProps {
  permissions: PermissionMatrix;
  isPlatformAdmin?: boolean;
  businessModules: Partial<Record<BusinessModuleKey, boolean>>;
  isOwner: boolean;
  canWrite: boolean;
  businessName: string;
  displayName: string;
  displayInitial: string;
  roleLabel: string;
  pathname: string;
  hideBottomNav: boolean;
  loggingOut: boolean;
  unreadOrderCount?: number;
  onLogout: () => void;
}

export default function AppNavigation(props: AppNavigationProps) {
  const [search, setSearch] = useState('');
  const permissionState = {
    read: Object.fromEntries(Object.entries(props.permissions).map(([module, value]) => [module, value.read])),
    write: Object.fromEntries(Object.entries(props.permissions).map(([module, value]) => [module, props.canWrite && value.write])),
    businessModules: props.businessModules,
    isOwner: props.isOwner,
  };
  const items = getVisibleNavigation(NAV_ITEMS, permissionState);
  if (props.isPlatformAdmin) items.push({ name: 'Plataforma', path: '/plataforma', icon: Building2, module: null });
  const visibleAdvancedTools = getVisibleNavigation(ADVANCED_TOOL_ITEMS, permissionState);
  if (visibleAdvancedTools.length > 0) {
    items.push({ ...ADVANCED_TOOLS_NAV_ITEM, searchTerms: visibleAdvancedTools.map(item => item.name) });
  }
  const mobileItems = items.filter(item => !item.desktopOnly);
  const actions = getQuickActions(permissionState);
  const groups = DESKTOP_NAVIGATION_GROUPS.map(group => ({
    ...group,
    items: items.filter(item => group.paths.some(path => path === item.path)),
  })).filter(group => group.items.length > 0);
  const mobileGroups = NAVIGATION_GROUPS.map(group => ({
    ...group,
    items: mobileItems.filter(item => group.paths.some(path => path === item.path)),
  })).filter(group => group.items.length > 0);
  const filteredGroups = groups.map(group => ({
    ...group,
    items: group.items.filter(item => matchesMobileNavigationSearch([item.name, ...(item.searchTerms ?? [])].join(' '), search)),
  })).filter(group => group.items.length > 0);
  const primaryItems = getMobilePrimaryItems(mobileItems);

  return <>
    <aside className="app-sidebar hidden lg:flex flex-col w-64 text-white shrink-0">
      <div className="p-6"><h1 className="brand-mark text-2xl font-extrabold text-white">RivaStock</h1><p className="mt-1 text-xs text-slate-400">{props.businessName}</p></div>
      <div className="px-4 pb-3">
        <Link to="/" className={cn('nav-item flex min-h-11 items-center gap-3 px-3 py-2 transition-colors', props.pathname === '/' ? 'nav-item-active text-white' : 'text-slate-400 hover:bg-white/5 hover:text-white')}><LayoutDashboard size={19} strokeWidth={1.8} /><span className="font-medium">Inicio</span></Link>
        <label className="sidebar-search mt-3 flex min-h-11 items-center gap-2 rounded-xl border px-3 text-slate-400 transition-all"><Search size={16} className="shrink-0" /><input aria-label="Buscar en el menú" placeholder="Buscar módulo..." value={search} onChange={event => setSearch(event.target.value)} className="min-w-0 flex-1 bg-transparent text-sm text-white outline-none placeholder:text-slate-500" />{search && <button type="button" aria-label="Limpiar búsqueda del menú" onClick={() => setSearch('')} className="grid size-7 shrink-0 place-items-center rounded-lg text-slate-400 hover:bg-white/10 hover:text-white"><X size={14} /></button>}</label>
      </div>
      <nav className="flex-1 min-h-0 px-4 pb-6 space-y-5 overflow-y-auto overscroll-contain">
        {filteredGroups.length === 0 && search.trim() && <p className="px-3 py-4 text-sm text-slate-500">No encontré esa sección.</p>}
        {filteredGroups.map(group => <section key={group.label} className="space-y-1">
          <p className="px-3 text-[10px] font-semibold uppercase tracking-[0.14em] text-slate-500">{group.label}</p>
          {group.items.map(item => {
            const Icon = item.icon;
            const active = item.path === '/' ? props.pathname === '/' : item.path === '/revendedores' ? props.pathname === '/revendedores' : item.path === '/herramientas-avanzadas' ? isAdvancedToolPath(props.pathname) : props.pathname === item.path || props.pathname.startsWith(`${item.path}/`);
            return <Link key={item.path} to={item.path} aria-current={active ? 'page' : undefined} className={cn('nav-item flex min-h-11 items-center gap-3 px-3 py-2 transition-colors group', active ? 'nav-item-active text-white' : 'text-slate-400 hover:bg-white/5 hover:text-white')}><Icon size={19} strokeWidth={1.8} /><span className="font-medium">{item.name}</span>{item.path === '/pedidos' && Boolean(props.unreadOrderCount) && <span aria-label={`${props.unreadOrderCount} pedidos nuevos`} className="ml-auto grid min-w-5 place-items-center rounded-full bg-rose-600 px-1.5 py-0.5 text-[10px] font-black text-white">{props.unreadOrderCount}</span>}</Link>;
          })}
        </section>)}
      </nav>
      <div className="p-4 mt-auto border-t border-slate-800 space-y-2 shrink-0">
        <div className="flex items-center gap-3 px-3 py-2"><div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--brand)] text-sm font-bold text-white">{props.displayInitial}</div><div className="min-w-0"><p className="truncate text-sm font-semibold text-white">{props.displayName}</p><p className="truncate text-xs text-slate-500">{props.roleLabel}</p></div></div>
        <button type="button" onClick={props.onLogout} disabled={props.loggingOut} className="nav-item flex min-h-11 w-full items-center gap-3 px-3 py-2 text-slate-400 transition-colors hover:text-rose-300 disabled:opacity-50"><LogOut size={20} /><span className="font-medium">Cerrar sesión</span></button>
      </div>
    </aside>
    {!props.hideBottomNav && <MobileNavigation primaryItems={primaryItems} navItems={mobileItems} navGroups={mobileGroups} quickActions={actions} pathname={props.pathname} onLogout={props.onLogout} loggingOut={props.loggingOut} displayName={props.displayName} displayInitial={props.displayInitial} roleLabel={props.roleLabel} unreadOrderCount={props.unreadOrderCount ?? 0} />}
  </>;
}
