import type { ModuleKey } from '../types';
import type { BusinessModuleKey } from './businessModules';
import { normalizeBusinessModules } from './businessModules';

export interface NavigationEntry {
  name: string;
  path: string;
  module: ModuleKey | null;
  businessModule?: BusinessModuleKey;
  ownerOnly?: boolean;
  desktopOnly?: boolean;
  searchTerms?: string[];
}

export interface NavigationPermissionState {
  read: Partial<Record<ModuleKey, boolean>>;
  write?: Partial<Record<ModuleKey, boolean>>;
  businessModules: Partial<Record<BusinessModuleKey, boolean>>;
  isOwner: boolean;
}

export const ADVANCED_TOOL_ITEMS: NavigationEntry[] = [
  { name: 'Conocimientos', path: '/ia/conocimientos', module: null, businessModule: 'knowledge', ownerOnly: true },
  { name: 'Automatizaciones', path: '/automatizaciones', module: 'stock', businessModule: 'automation' },
  { name: 'Asistente IA', path: '/ia', module: null, businessModule: 'ai', ownerOnly: true },
];

export function isAdvancedToolPath(pathname: string): boolean {
  return ADVANCED_TOOL_ITEMS.some(item => pathname === item.path || pathname.startsWith(`${item.path}/`));
}

const ADVANCED_TOOLS_NAVIGATION_GROUP = { label: 'Más herramientas', paths: ['/herramientas-avanzadas'] } as const;

export const NAVIGATION_GROUPS = [
  { label: 'Vender', paths: ['/ventas', '/presupuestos', '/pedidos', '/omnichannel', '/consulta-rapida'] },
  { label: 'Productos', paths: ['/stock', '/catalogo-online', '/ingresos', '/fotos'] },
  { label: 'Clientes y proveedores', paths: ['/clientes', '/proveedores', '/revendedores', '/compras'] },
  { label: 'Dinero', paths: ['/caja', '/reportes', '/calculadora'] },
  { label: 'Herramientas', paths: ['/trazabilidad', '/config'] },
  { label: 'Administración', paths: ['/plataforma'] },
  { label: 'Súper ofertas', paths: ['/super-ofertas'] },
  ADVANCED_TOOLS_NAVIGATION_GROUP,
] as const;

export const DESKTOP_NAVIGATION_GROUPS = [
  NAVIGATION_GROUPS[0],
  NAVIGATION_GROUPS[1],
  { label: 'Relaciones', paths: ['/revendedores'] },
  { ...NAVIGATION_GROUPS[2], paths: NAVIGATION_GROUPS[2].paths.filter(path => path !== '/revendedores') },
  NAVIGATION_GROUPS[3],
  NAVIGATION_GROUPS[4],
  NAVIGATION_GROUPS[5],
  { label: 'Súper ofertas', paths: ['/super-ofertas'] },
  ADVANCED_TOOLS_NAVIGATION_GROUP,
] as const;

export const QUICK_ACTIONS: Array<{ label: string; description: string; path: string; module: ModuleKey; businessModule: BusinessModuleKey; write?: boolean }> = [
  { label: 'Nueva venta', description: 'Un producto o varios', path: '/ventas?action=new', module: 'ventas', businessModule: 'sales', write: true },
  { label: 'Modo POS', description: 'Escanear y cobrar', path: '/pos', module: 'ventas', businessModule: 'sales', write: true },
  { label: 'Registrar gasto', description: 'Sale de la caja', path: '/caja?action=expense', module: 'caja', businessModule: 'cash', write: true },
  { label: 'Cobro de cliente', description: 'Cuenta corriente', path: '/clientes?action=collect', module: 'clientes', businessModule: 'customers', write: true },
  { label: 'Presupuesto', description: 'Para mandar al cliente', path: '/presupuestos?action=new', module: 'presupuestos', businessModule: 'quotes', write: true },
  { label: 'Ingreso de mercadería', description: 'Cargar lo que llegó', path: '/ingresos?action=new', module: 'ingresos', businessModule: 'intake', write: true },
];

export function getVisibleNavigation<T extends NavigationEntry>(items: T[], state: NavigationPermissionState): T[] {
  const businessModules = normalizeBusinessModules(state.businessModules);
  return items.filter(item => (!item.ownerOnly || state.isOwner)
    && (item.module === null || state.read[item.module] === true)
    && (!item.businessModule || businessModules[item.businessModule] === true));
}

export function getQuickActions(state: NavigationPermissionState) {
  const businessModules = normalizeBusinessModules(state.businessModules);
  return QUICK_ACTIONS.filter(action => state.read[action.module] === true
    && businessModules[action.businessModule] === true
    && (!action.write || state.write?.[action.module] === true));
}

export function matchesMobileNavigationSearch(value: string, query: string): boolean {
  const normalizedQuery = query.trim().toLocaleLowerCase('es-AR');
  return !normalizedQuery || value.toLocaleLowerCase('es-AR').includes(normalizedQuery);
}

export function getMobilePrimaryItems<T extends NavigationEntry>(items: T[]): [T | undefined, T | undefined, T | undefined, T | undefined] {
  const home = items.find(item => item.path === '/');
  const used = new Set<string>(home ? [home.path] : []);
  const preferred = ['/stock', '/ventas', '/consulta-rapida'];
  const slots: Array<T | undefined> = [];
  for (const path of preferred) {
    const item = items.find(entry => entry.path === path && !used.has(entry.path));
    if (item) {
      slots.push(item);
      used.add(item.path);
      continue;
    }
    const substitute = items.find(entry => !used.has(entry.path));
    slots.push(substitute);
    if (substitute) used.add(substitute.path);
  }
  return [home, slots[0], slots[1], slots[2]] as [T | undefined, T | undefined, T | undefined, T | undefined];
}
