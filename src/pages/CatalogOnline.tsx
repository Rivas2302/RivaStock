import { Suspense, useCallback, useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { AlertCircle, BarChart3, Globe, LoaderCircle } from 'lucide-react';
import { useAuth } from '../AuthContext';
import { useBusinessPlan } from '../hooks/useBusinessPlan';
import { db, uploadToStorage } from '../lib/db';
import { lazyWithRetry } from '../lib/lazyWithRetry';
import { filterOwnInventoryProducts } from '../lib/ownInventory';
import { optimizeCatalogCover, optimizeCatalogShareCard, optimizeUploadImage } from '../lib/imageOptimization';
import { normalizeCatalogSlug } from '../lib/catalogSlug';
import { deleteCatalogHeroVideo, uploadCatalogHeroVideo } from '../lib/catalogVideoStorage';
import type { CatalogConfig, Category, Product } from '../types';
import CatalogCustomizer from '../components/settings/CatalogCustomizer';

const CatalogAnalytics = lazyWithRetry('src/pages/CatalogAnalytics.tsx', () => import('./CatalogAnalytics'));

const DEFAULT_CATALOG_CONFIG = {
  enabled: true,
  showPrices: true,
  showStock: true,
  showStockQuantity: false,
  showOutOfStock: false,
  allowOrders: true,
  welcomeMessage: 'Encontr� lo que busc�s.',
  primaryColor: '#6366f1',
  accentColor: '#6366f1',
  layout: 'Grid' as const,
  fontStyle: 'Modern' as const,
};

export default function CatalogOnline() {
  const { user, permissions } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const { plan, loading: planLoading, error: planError } = useBusinessPlan();
  const canEdit = Boolean(permissions.config.write && !planLoading && !planError && plan && plan.status !== 'suspended');
  const [activeView, setActiveView] = useState<'settings' | 'analytics'>(() => (
    new URLSearchParams(location.search).get('view') === 'analytics' ? 'analytics' : 'settings'
  ));
  const [config, setConfig] = useState<CatalogConfig | null>(null);
  const [categories, setCategories] = useState<Category[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    setActiveView(new URLSearchParams(location.search).get('view') === 'analytics' ? 'analytics' : 'settings');
  }, [location.search]);

  const selectView = (view: 'settings' | 'analytics') => {
    navigate({ pathname: location.pathname, search: view === 'analytics' ? '?view=analytics' : '' }, { replace: true });
  };

  useEffect(() => {
    if (!user) {
      setLoading(false);
      return;
    }
    let active = true;
    setLoading(true);
    setError('');
    void Promise.all([
      db.list<Category>('categories', user.uid),
      db.list<Product>('products', user.uid),
      db.list<CatalogConfig>('catalog_configs', user.uid),
    ]).then(async ([loadedCategories, loadedProducts, catalogConfigs]) => {
      let catalogConfig = catalogConfigs[0] ?? null;
      if (!catalogConfig && canEdit) {
        const baseSlug = normalizeCatalogSlug(user.businessName || 'tienda') || 'tienda';
        const slug = await db.getUniqueSlug(baseSlug);
        catalogConfig = await db.create<CatalogConfig>('catalog_configs', {
          id: crypto.randomUUID(),
          ownerUid: user.uid,
          businessName: user.businessName || 'Mi Tienda',
          slug,
          ...DEFAULT_CATALOG_CONFIG,
        });
      }
      if (!active) return;
      setCategories(loadedCategories);
      setProducts(filterOwnInventoryProducts(loadedProducts));
      setConfig(catalogConfig);
      setLoading(false);
    }).catch(reason => {
      if (!active) return;
      setError(reason instanceof Error ? reason.message : 'No se pudo cargar el cat�logo.');
      setLoading(false);
    });
    return () => { active = false; };
  }, [user?.uid, user?.businessName, canEdit]);

  const save = useCallback(async (updates: Partial<CatalogConfig>) => {
    if (!config || !canEdit) throw new Error('No ten�s permiso para editar el cat�logo.');
    await db.update('catalog_configs', config.id, updates);
    setConfig(current => current ? { ...current, ...updates } : current);
  }, [canEdit, config]);

  const upload = useCallback(async (file: File, folder: string, optimize: (file: File) => Promise<Blob>, maxBytes: number) => {
    if (!user || !canEdit) throw new Error('No ten�s permiso para subir im�genes.');
    const optimized = await optimize(file);
    if (optimized.size > maxBytes) throw new Error(`La imagen debe pesar menos de ${Math.floor(maxBytes / 1000)} KB.`);
    return uploadToStorage(`${user.uid}/${folder}/${crypto.randomUUID()}.webp`, optimized, 'image/webp');
  }, [canEdit, user?.uid]);

  const uploadLogo = useCallback(async (file: File) => {
    if (file.size > 2 * 1024 * 1024) throw new Error('El logo debe pesar menos de 2 MB.');
    return upload(file, 'logo', file => optimizeUploadImage(file, 1024), 2 * 1024 * 1024);
  }, [upload]);
  const uploadCover = useCallback((file: File) => upload(file, 'catalog-cover', optimizeCatalogCover, 300_000), [upload]);
  const uploadCategoryPhoto = useCallback((file: File) => upload(file, 'catalog-category', optimizeCatalogCover, 300_000), [upload]);
  const uploadShareImage = useCallback((file: File) => upload(file, 'catalog-share', optimizeCatalogShareCard, 300_000), [upload]);
  const uploadHeroVideo = useCallback((file: File, onProgress: (progress: number) => void, signal: AbortSignal) => {
    if (!user?.uid || !canEdit) throw new Error('No ten�s permiso para subir videos.');
    return uploadCatalogHeroVideo(file, user.uid, onProgress, signal);
  }, [canEdit, user?.uid]);

  if (loading || planLoading) return <div role="status" className="flex min-h-72 items-center justify-center gap-3 text-slate-600 dark:text-slate-300"><LoaderCircle className="animate-spin" size={20}/>Cargando Cat�logo online.</div>;
  if (error) return <section role="alert" className="mx-auto max-w-3xl rounded-2xl border border-rose-200 bg-rose-50 p-5 text-rose-900 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-100"><div className="flex items-start gap-3"><AlertCircle size={20} className="mt-0.5 shrink-0"/><div><h1 className="font-bold">No se pudo abrir Cat�logo online</h1><p className="mt-1 text-sm">{error}</p></div></div></section>;
  if (!config && activeView !== 'analytics') return <section className="mx-auto max-w-3xl rounded-2xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900"><h1 className="text-xl font-bold text-slate-900 dark:text-white">Cat�logo online</h1><p className="mt-2 text-sm text-slate-600 dark:text-slate-300">Todav�a no hay un cat�logo configurado para este negocio. Pedile a una persona con permiso de edici�n que lo inicialice.</p></section>;

  return <main className="space-y-4">
    <header className="flex flex-wrap items-end justify-between gap-3">
      <div><h1 className="text-2xl font-bold text-slate-900 dark:text-white">Cat�logo online</h1><p className="mt-1 text-sm text-slate-600 dark:text-slate-300">{activeView === 'analytics' ? 'Consult� las visitas, interacciones y pedidos de tu cat�logo p�blico.' : 'Dise�� la experiencia p�blica, revis� la vista previa y public� cuando est� lista.'}</p></div>
      {!canEdit && <p className="text-sm text-amber-800 dark:text-amber-200">El cat�logo est� disponible en modo de consulta.</p>}
    </header>
    <div className="inline-flex max-w-full gap-1 overflow-x-auto rounded-xl bg-slate-100 p-1 dark:bg-slate-800" role="tablist" aria-label="Secciones del Cat�logo online">
      <button type="button" role="tab" aria-selected={activeView === 'settings'} onClick={() => selectView('settings')} className={`flex items-center gap-2 whitespace-nowrap rounded-lg px-4 py-2.5 text-sm font-semibold transition-colors ${activeView === 'settings' ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-900 dark:text-white' : 'text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'}`}>
        <Globe size={16} />Configuraci�n
      </button>
      <button type="button" role="tab" aria-selected={activeView === 'analytics'} onClick={() => selectView('analytics')} className={`flex items-center gap-2 whitespace-nowrap rounded-lg px-4 py-2.5 text-sm font-semibold transition-colors ${activeView === 'analytics' ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-900 dark:text-white' : 'text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'}`}>
        <BarChart3 size={16} />Reportes
      </button>
    </div>
    {activeView === 'analytics' ? (
      <Suspense fallback={<div role="status" className="py-12 text-center text-sm text-slate-500">Cargando reportes del cat�logo.</div>}>
        <CatalogAnalytics embedded />
      </Suspense>
    ) : config ? (
      <fieldset disabled={!canEdit} className="min-w-0 border-0 p-0 disabled:opacity-80">
        <CatalogCustomizer
          config={config}
          categories={categories}
          products={products}
          canEdit={canEdit}
          onSave={save}
          onUploadCover={uploadCover}
          onUploadLogo={uploadLogo}
          onUploadCategoryPhoto={uploadCategoryPhoto}
          onUploadShareImage={uploadShareImage}
          onUploadHeroVideo={uploadHeroVideo}
          onDeleteHeroVideo={deleteCatalogHeroVideo}
        />
      </fieldset>
    ) : null}
  </main>;
}

