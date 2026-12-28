import { useState, useEffect, lazy, Suspense } from 'react';
import { useNavigate, useLocation, Link } from 'react-router-dom';
import { useAuth } from '../AuthContext';
import { useBusinessPlan } from '../hooks/useBusinessPlan';
import { useTheme } from '../components/ThemeProvider';
import TeamTab from '../components/team/TeamTab';
import InventoryOwnersTab from '../components/inventory/InventoryOwnersTab';
import { db, uploadToStorage, deleteFromStorage } from '../lib/db';
import { getProductPhotoStorageUrls } from '../lib/productPhotos';
import { optimizeUploadImage } from '../lib/imageOptimization';
import {
  Category,
  PriceRange,
  UserProfile,
  Product
} from '../types';
import { formatCurrency, cn } from '../lib/utils';
import { changeAccountPassword, saveAccountProfile, validateDisplayName } from '../lib/accountProfile';
import { Settings as SettingsIcon, Plus, Trash2, Palette, Tags, DollarSign, Moon, Sun, Copy, ExternalLink, Wrench, AlertTriangle, CheckCircle2, Users, ContactRound, Smartphone, Globe } from 'lucide-react';
import Modal from '../components/Modal';
import { diagnoseDuplicates, type DiagnosticReport } from '../lib/duplicateDiagnostics';
import { motion, AnimatePresence } from 'motion/react';
import { useIsMobile } from '../hooks/useIsMobile';
import MobileSettingsMenu, { type MobileSettingsScreen } from '../components/settings/MobileSettingsMenu';
import { usePWAInstall } from '../components/PWAInstallProvider';

const ChannelsPanel = lazy(() => import('../components/omnichannel/ChannelsPanel'));

type Tab = 'general' | 'categories' | 'owners' | 'prices' | 'maintenance' | 'equipo' | 'channels';

const TABS: ReadonlyArray<Tab> = ['general', 'categories', 'owners', 'prices', 'maintenance', 'equipo', 'channels'];

function isTab(value: string): value is Tab {
  return (TABS as ReadonlyArray<string>).includes(value);
}

function mobileSettingsScreenTitle(screen: MobileSettingsScreen): string {
  const titles: Record<MobileSettingsScreen, string> = {
    business: 'Datos del negocio',
    profile: 'Mi perfil',
    categories: 'Categorías',
    prices: 'Rangos de precio',
    owners: 'Titulares del inventario',
    team: 'Equipo',
    channels: 'Canales',
    maintenance: 'Mantenimiento',
    appearance: 'Apariencia',
    danger: 'Zona de peligro',
  };
  return titles[screen];
}

function isMobileSettingsScreen(value: unknown): value is MobileSettingsScreen {
  return ['business', 'profile', 'categories', 'prices', 'owners', 'team', 'maintenance', 'appearance', 'danger', 'channels'].includes(String(value));
}

export default function Settings() {
  const { user, authUser, updateUser, refetchToken, isOwner, refreshAuthProfile } = useAuth();
  const { plan: businessPlan, loading: businessPlanLoading, error: businessPlanError } = useBusinessPlan();
  const canWriteBusiness = !businessPlanLoading && !businessPlanError && businessPlan !== null && businessPlan.status !== 'suspended';
  const { theme, toggleTheme } = useTheme();
  const { openInstall } = usePWAInstall();
  const isMobile = useIsMobile();
  const navigate = useNavigate();
  const location = useLocation();
  const [activeTab, setActiveTab] = useState<Tab>(() => {
    const tabFromQuery = new URLSearchParams(location.search).get('tab');
    if (tabFromQuery && isTab(tabFromQuery) && (isOwner || !['channels', 'equipo'].includes(tabFromQuery))) return tabFromQuery;
    return 'general';
  });
  const [mobileSubscreen, setMobileSubscreen] = useState<MobileSettingsScreen | null>(null);
  const [deleteConfirmationName, setDeleteConfirmationName] = useState('');
  useEffect(() => {
    if (!isMobile) return;
    const screen = (location.state as { mobileSettingsScreen?: unknown } | null)?.mobileSettingsScreen;
    const requestedTab = new URLSearchParams(location.search).get('tab');
    setMobileSubscreen(isMobileSettingsScreen(screen) ? screen : requestedTab === 'channels' && isOwner ? 'channels' : null);
  }, [isMobile, location.key, location.state, location.search, isOwner]);

  const [loading, setLoading] = useState(true);
  
  // Data states
  const [categories, setCategories] = useState<Category[]>([]);
  const [priceRanges, setPriceRanges] = useState<PriceRange[]>([]);

  // Form states
  const [businessName, setBusinessName] = useState(user?.businessName || '');
  const [phone, setPhone] = useState(user?.phone || '');
  const [emailContact, setEmailContact] = useState(user?.email_contact || '');
  const [profileName, setProfileName] = useState(authUser?.displayName ?? '');
  const [currentAccountPassword, setCurrentAccountPassword] = useState('');
  const [newAccountPassword, setNewAccountPassword] = useState('');
  const [confirmAccountPassword, setConfirmAccountPassword] = useState('');
  const [savingAccountProfile, setSavingAccountProfile] = useState(false);
  const [savingAccountPassword, setSavingAccountPassword] = useState(false);
  const [newCategory, setNewCategory] = useState('');
  const [message, setMessage] = useState<{ text: string; type: 'success' | 'error' } | null>(null);
  const [newPriceRange, setNewPriceRange] = useState<Partial<PriceRange>>({
    minPrice: 0,
    maxPrice: null,
    markupPercent: 0
  });
  const [isDeleteCategoryModalOpen, setIsDeleteCategoryModalOpen] = useState(false);
  const [isDeleteDataModalOpen, setIsDeleteDataModalOpen] = useState(false);
  const [isDeletingData, setIsDeletingData] = useState(false);
  const [categoryToDelete, setCategoryToDelete] = useState<Category | null>(null);

  useEffect(() => {
    if (authUser?.displayName && !profileName) setProfileName(authUser.displayName);
  }, [authUser?.displayName, profileName]);

  const [isUploadingLogo, setIsUploadingLogo] = useState(false);
  const [isUploadingBanner, setIsUploadingBanner] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [bannerUploadProgress, setBannerUploadProgress] = useState(0);

  // Maintenance: duplicate diagnostic states
  const [diagnosing, setDiagnosing] = useState(false);
  const [diagReport, setDiagReport] = useState<DiagnosticReport | null>(null);

  const fetchData = async () => {
    if (!user) return;
    try {
      const [cat, pr] = await Promise.all([
        db.list<Category>('categories', user.uid),
        db.list<PriceRange>('price_ranges', user.uid),
      ]);

    setCategories(cat);
    setPriceRanges(pr.sort((a, b) => a.minPrice - b.minPrice));
    setLoading(false);
    } catch (error) {
      console.error('fetchData: Error fetching data', error);
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchData();
  }, [user, refetchToken, canWriteBusiness]);

  const showMessage = (text: string, type: 'success' | 'error' = 'success') => {
    setMessage({ text, type });
    setTimeout(() => setMessage(null), 3000);
  };

  const handleDeleteCategory = async (reassign: boolean) => {
    if (!canWriteBusiness || !categoryToDelete || !user) return;
    
    // Find products using this category
    const products = await db.find<Product>('products', 'categoryId', categoryToDelete.id);
    
    if (reassign) {
      // Reassign products to "Sin categoría"
      for (const product of products) {
        await db.update('products', product.id, { categoryId: '', category: 'Sin categoría' });
      }
    } else {
      // Delete products
      for (const product of products) {
        await db.delete('products', product.id);
        await Promise.allSettled(getProductPhotoStorageUrls(product).map(deleteFromStorage));
      }
    }
    
    await db.delete('categories', categoryToDelete.id);
    setCategoryToDelete(null);
    setIsDeleteCategoryModalOpen(false);
    fetchData();
    showMessage('Categoría eliminada correctamente');
  };

  const handleUpdateProfile = async () => {
    if (!canWriteBusiness || !user) return;

    const trimmedName = businessName.trim();
    const updated = await db.update<UserProfile>('users', user.uid, {
      businessName: trimmedName,
      phone: phone.trim(),
      email_contact: emailContact.trim(),
    });
    updateUser(updated); // Update context
    
    showMessage('Configuración general guardada');
  };

  const handleUpdateAccountProfile = async () => {
    const nameError = validateDisplayName(profileName);
    if (nameError) { showMessage(nameError, 'error'); return; }
    setSavingAccountProfile(true);
    try {
      await saveAccountProfile(profileName);
      await refreshAuthProfile();
      showMessage('Mi perfil quedó actualizado');
    } catch (error) {
      showMessage(error instanceof Error ? error.message : 'No se pudo guardar tu perfil.', 'error');
    } finally {
      setSavingAccountProfile(false);
    }
  };

  const handleChangeAccountPassword = async () => {
    if (newAccountPassword !== confirmAccountPassword) {
      showMessage('Las contraseñas nuevas no coinciden.', 'error');
      return;
    }
    setSavingAccountPassword(true);
    try {
      await changeAccountPassword(currentAccountPassword, newAccountPassword);
      await refreshAuthProfile();
      setCurrentAccountPassword('');
      setNewAccountPassword('');
      setConfirmAccountPassword('');
      showMessage('La contraseña quedó actualizada');
    } catch (error) {
      showMessage(error instanceof Error ? error.message : 'No se pudo cambiar la contraseña.', 'error');
    } finally {
      setSavingAccountPassword(false);
    }
  };

  const handleToggleDarkMode = () => {
    toggleTheme();
  };

  const handleAddCategory = async () => {
    if (!canWriteBusiness || !user || !newCategory) return;
    await db.create('categories', {
      id: crypto.randomUUID(),
      name: newCategory,
      ownerUid: user.uid
    });
    setNewCategory('');
    fetchData();
  };

  const handleAddPriceRange = async () => {
    if (!canWriteBusiness || !user) return;
    await db.create('price_ranges', {
      ...newPriceRange,
      id: crypto.randomUUID(),
      ownerUid: user.uid
    } as PriceRange);
    setNewPriceRange({ minPrice: 0, maxPrice: null, markupPercent: 0 });
    fetchData();
  };

  const handleDeletePriceRange = async (id: string) => {
    if (!canWriteBusiness) return;
    await db.delete('price_ranges', id);
    fetchData();
  };

  const [selectedModules, setSelectedModules] = useState<Record<string, boolean>>({
    products: false,
    sales: false,
    cash_flow: false,
    orders: false,
    catalog: false,
    history: false
  });
  const [deleteStep, setDeleteStep] = useState<'selection' | 'confirmation'>('selection');

  const openMobileSettingsScreen = (tab: Tab, screen: MobileSettingsScreen) => {
    setActiveTab(tab);
    setMobileSubscreen(screen);
    navigate(`${location.pathname}${location.search}${location.hash}`, { state: { ...(location.state ?? {}), mobileSettingsScreen: screen } });
  };
  const returnToMobileSettingsMenu = () => {
    navigate(-1);
    setMobileSubscreen(null);
    setActiveTab('general');
  };

  const businessNameMatches = deleteConfirmationName.trim() === (user?.businessName ?? '').trim();

  const toggleModule = (module: string) => {
    if (module === 'all') {
      const allSelected = Object.values(selectedModules).every(Boolean);
      const newSelection = Object.keys(selectedModules).reduce((acc, key) => ({ ...acc, [key]: !allSelected }), {});
      setSelectedModules(newSelection);
    } else {
      setSelectedModules(prev => ({ ...prev, [module]: !prev[module] }));
    }
  };

  const handleDeleteSelectedData = async () => {
    if (!canWriteBusiness || !user) return;
    setIsDeletingData(true);
    try {
      const moduleMap: Record<string, string[]> = {
        products: ['products'],
        sales: ['sales'],
        cash_flow: ['cash_flow'],
        orders: ['orders'],
        catalog: ['products'], // Assuming catalog means products with showInCatalog: true
        history: ['stock_intakes']
      };

      const collectionsToDelete = new Set<string>();
      Object.entries(selectedModules).forEach(([module, selected]) => {
        if (selected) {
          moduleMap[module].forEach(col => collectionsToDelete.add(col));
        }
      });

      for (const col of collectionsToDelete) {
        const items = await db.list<{ id: string; showInCatalog?: boolean }>(col, user.uid);
        for (const item of items) {
          if (item.id) {
            // Special handling for catalog: only delete if showInCatalog is true
            if (selectedModules.catalog && !selectedModules.products && col === 'products') {
              if (item.showInCatalog) {
                await db.delete(col, item.id);
                await Promise.allSettled(getProductPhotoStorageUrls(item as Product).map(deleteFromStorage));
              }
            } else {
              await db.delete(col, item.id);
              if (col === 'products') {
                await Promise.allSettled(getProductPhotoStorageUrls(item as Product).map(deleteFromStorage));
              }
            }
          }
        }
      }
      setIsDeleteDataModalOpen(false);
      setDeleteStep('selection');
      setSelectedModules({ products: false, sales: false, cash_flow: false, orders: false, catalog: false, history: false });
      setMessage({ text: 'Datos seleccionados eliminados correctamente', type: 'success' });
    } catch (error) {
      console.error('Error deleting data:', error);
      setMessage({ text: 'Error al eliminar los datos', type: 'error' });
    } finally {
      setIsDeletingData(false);
    }
  };

  const tabs: { id: Tab; label: string; icon: typeof SettingsIcon }[] = [
    { id: 'general', label: 'General', icon: SettingsIcon },
    { id: 'categories', label: 'Categorías', icon: Tags },
    { id: 'owners', label: 'Titulares', icon: ContactRound },
    { id: 'prices', label: 'Rangos de Precio', icon: DollarSign },
    { id: 'maintenance', label: 'Mantenimiento', icon: Wrench },
    ...(isOwner ? [{ id: 'channels' as Tab, label: 'Canales', icon: Globe }] : []),
    ...(isOwner ? [{ id: 'equipo' as Tab, label: 'Equipo', icon: Users }] : []),
  ];

  return (
    <div className="settings-page space-y-6">
      {isMobile && mobileSubscreen === null ? <MobileSettingsMenu
        businessName={businessName}
        planName={businessPlan?.planName}
        darkMode={theme === 'dark'}
        onToggleDarkMode={handleToggleDarkMode}
        onOpen={openMobileSettingsScreen}
        onInstallApp={() => void openInstall()}
        isOwner={isOwner}
      /> : <>
      {isMobile && mobileSubscreen && <div className="mx-auto w-full max-w-xl px-4 pt-3">
        <button type="button" onClick={returnToMobileSettingsMenu} className="min-h-11 text-sm font-semibold text-indigo-700 dark:text-indigo-300">‹ Volver a Configuración</button>
        <h1 className="mt-1 text-2xl font-bold">{mobileSettingsScreenTitle(mobileSubscreen)}</h1>
      </div>}
      {!isMobile && <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-slate-900 dark:text-white">Configuración</h2>
          <p className="text-slate-500 dark:text-slate-400">Personaliza tu experiencia y gestiona tu negocio</p>
          {isOwner && !businessPlanLoading && !businessPlanError && businessPlan && (
            <p className="mt-2 text-sm font-semibold text-indigo-700 dark:text-indigo-300">Plan actual: {businessPlan.planName}</p>
          )}
        </div>
        <button type="button" onClick={() => void openInstall()} className="inline-flex min-h-11 items-center justify-center gap-2 self-start rounded-xl border border-slate-200 px-4 text-sm font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"><Smartphone size={18}/>Instalar app</button>
      </div>}

      <div className="flex flex-col lg:flex-row gap-8">
        {/* Sidebar Tabs */}
        <div className={cn('settings-tabs lg:w-64 flex flex-row lg:flex-col gap-1 overflow-x-auto pb-2 lg:pb-0 scrollbar-hide', isMobile && 'hidden')}>
          {tabs.map((tab) => (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id as Tab)}
              className={cn(
                "flex items-center gap-3 px-4 py-3 rounded-xl text-sm font-bold transition-all whitespace-nowrap",
                activeTab === tab.id
                  ? "bg-indigo-600 text-white shadow-lg shadow-indigo-500/20"
                  : "text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
              )}
            >
              <tab.icon size={18} />
              {tab.label}
            </button>
          ))}
        </div>

        {/* Content Area */}
        <div className="settings-panel flex-1 bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden relative">
          <fieldset disabled={!canWriteBusiness} className={cn('min-w-0 border-0 disabled:opacity-80', isMobile ? 'p-4' : 'p-8')}>
            <AnimatePresence>
              {message && (
                <motion.div
                  initial={{ opacity: 0, y: -20 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -20 }}
                  className={cn(
                    "absolute top-4 left-1/2 -translate-x-1/2 px-6 py-3 rounded-2xl shadow-xl z-50 font-bold text-sm",
                    message.type === 'success' ? "bg-emerald-500 text-white" : "bg-rose-500 text-white"
                  )}
                >
                  {message.text}
                </motion.div>
              )}
            </AnimatePresence>
            <AnimatePresence mode="wait">
              {activeTab === 'channels' && isOwner && <Suspense fallback={<p>Cargando canales…</p>}><ChannelsPanel /></Suspense>}
              {activeTab === 'general' && (
                <motion.div
                  key="general"
                  initial={{ opacity: 0, x: 10 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -10 }}
                  className="space-y-8"
                >
                  <section className={cn('max-w-xl', isMobile && mobileSubscreen !== 'profile' && 'hidden')}>
                    <h3 className="mb-2 text-lg font-bold text-slate-900 dark:text-white">Mi perfil</h3>
                    <p className="mb-5 text-sm text-slate-500 dark:text-slate-400">Tu nombre se muestra en el saludo y en el equipo. Tu email se usa para iniciar sesión.</p>
                    <div className="max-w-md space-y-4">
                      <div>
                        <label htmlFor="account-display-name" className="mb-1.5 block text-sm font-medium text-slate-700 dark:text-slate-300">¿Cómo te llamás?</label>
                        <input id="account-display-name" autoComplete="name" maxLength={80} value={profileName} onChange={event => setProfileName(event.target.value)} className="w-full rounded-xl border border-slate-200 bg-slate-50 px-4 py-2.5 font-medium outline-none focus:ring-2 focus:ring-indigo-500 dark:border-slate-700 dark:bg-slate-800 dark:text-white" />
                      </div>
                      <button type="button" disabled={savingAccountProfile} onClick={() => void handleUpdateAccountProfile()} className="rounded-xl bg-indigo-600 px-6 py-2.5 font-bold text-white transition-colors hover:bg-indigo-700 disabled:opacity-60">{savingAccountProfile ? 'Guardando…' : 'Guardar mi perfil'}</button>
                    </div>
                  </section>

                  <section className={cn('max-w-xl border-t border-slate-200 pt-6 dark:border-slate-800', isMobile && mobileSubscreen !== 'profile' && 'hidden')}>
                    <h3 className="mb-2 text-lg font-bold text-slate-900 dark:text-white">Cambiar contraseña</h3>
                    <p className="mb-5 text-sm text-slate-500 dark:text-slate-400">Confirmamos tu contraseña actual con Supabase antes de guardar la nueva.</p>
                    <div className="max-w-md space-y-4">
                      <label className="block text-sm font-medium text-slate-700 dark:text-slate-300">Contraseña actual
                        <input type="password" autoComplete="current-password" value={currentAccountPassword} onChange={event => setCurrentAccountPassword(event.target.value)} className="mt-1.5 w-full rounded-xl border border-slate-200 bg-slate-50 px-4 py-2.5 outline-none focus:ring-2 focus:ring-indigo-500 dark:border-slate-700 dark:bg-slate-800 dark:text-white" />
                      </label>
                      <label className="block text-sm font-medium text-slate-700 dark:text-slate-300">Nueva contraseña
                        <input type="password" autoComplete="new-password" value={newAccountPassword} onChange={event => setNewAccountPassword(event.target.value)} placeholder="8 caracteres y al menos un número" className="mt-1.5 w-full rounded-xl border border-slate-200 bg-slate-50 px-4 py-2.5 outline-none focus:ring-2 focus:ring-indigo-500 dark:border-slate-700 dark:bg-slate-800 dark:text-white" />
                      </label>
                      <label className="block text-sm font-medium text-slate-700 dark:text-slate-300">Confirmar nueva contraseña
                        <input type="password" autoComplete="new-password" value={confirmAccountPassword} onChange={event => setConfirmAccountPassword(event.target.value)} className="mt-1.5 w-full rounded-xl border border-slate-200 bg-slate-50 px-4 py-2.5 outline-none focus:ring-2 focus:ring-indigo-500 dark:border-slate-700 dark:bg-slate-800 dark:text-white" />
                      </label>
                      <div className="flex flex-wrap items-center gap-4">
                        <button type="button" disabled={savingAccountPassword || !currentAccountPassword || !newAccountPassword || !confirmAccountPassword} onClick={() => void handleChangeAccountPassword()} className="rounded-xl bg-indigo-600 px-6 py-2.5 font-bold text-white transition-colors hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-60">{savingAccountPassword ? 'Actualizando…' : 'Cambiar contraseña'}</button>
                        <Link to="/forgot-password" className="text-sm font-semibold text-indigo-700 underline underline-offset-4 dark:text-indigo-300">Olvidé mi contraseña</Link>
                      </div>
                    </div>
                  </section>

                  <div className={cn(isMobile && mobileSubscreen !== 'business' && 'hidden')}>
                    <h3 className="text-lg font-bold text-slate-900 dark:text-white mb-6">Información del Negocio</h3>
                    <div className="max-w-md space-y-4">
                      <div>
                        <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1.5">Nombre del Negocio</label>
                        <input
                          type="text"
                          value={businessName}
                          onChange={(e) => setBusinessName(e.target.value)}
                          className="w-full px-4 py-2.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl focus:ring-2 focus:ring-indigo-500 outline-none dark:text-white font-bold"
                        />
                        <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">Este nombre identifica al negocio en la app. El nombre visible del catálogo y su enlace se editan en Catálogo online → Datos públicos.</p>
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1.5">Teléfono de contacto</label>
                        <input
                          type="tel"
                          value={phone}
                          onChange={(e) => setPhone(e.target.value)}
                          placeholder="+54 9 11 1234-5678"
                          className="w-full px-4 py-2.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl focus:ring-2 focus:ring-indigo-500 outline-none dark:text-white"
                        />
                        <p className="text-xs text-slate-500 mt-1 dark:text-slate-400">Se muestra en los presupuestos públicos. El catálogo usa el número configurado en Catálogo online → Pedidos y WhatsApp.</p>
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1.5">Email de contacto</label>
                        <input
                          type="email"
                          value={emailContact}
                          onChange={(e) => setEmailContact(e.target.value)}
                          placeholder="ventas@minegocio.com"
                          className="w-full px-4 py-2.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl focus:ring-2 focus:ring-indigo-500 outline-none dark:text-white"
                        />
                        <p className="text-xs text-slate-500 mt-1 dark:text-slate-400">Se muestra en los presupuestos públicos. Catálogo online → Datos públicos tiene un email separado para el catálogo.</p>
                      </div>
                      <button
                        onClick={handleUpdateProfile}
                        className="bg-indigo-600 hover:bg-indigo-700 text-white px-6 py-2.5 rounded-xl font-bold transition-all"
                      >
                        Guardar Cambios
                      </button>
                    </div>
                  </div>

                  <div className={cn('pt-8 border-t border-slate-100 dark:border-slate-800', isMobile && !['appearance', 'danger'].includes(mobileSubscreen ?? '') && 'hidden')}>
                    <h3 className={cn('text-lg font-bold text-slate-900 dark:text-white mb-6', isMobile && mobileSubscreen !== 'appearance' && 'hidden')}>Apariencia</h3>
                    <div className={cn('flex items-center justify-between max-w-md p-4 bg-slate-50 dark:bg-slate-800/50 rounded-2xl border border-slate-100 dark:border-slate-700', isMobile && mobileSubscreen !== 'appearance' && 'hidden')}>
                      <div className="flex items-center gap-3">
                        <div className="p-2 bg-white dark:bg-slate-800 rounded-xl shadow-sm">
                          {theme === 'dark' ? <Moon size={20} className="text-indigo-400" /> : <Sun size={20} className="text-amber-500" />}
                        </div>
                        <div>
                          <p className="font-bold text-slate-900 dark:text-white">Modo Oscuro</p>
                          <p className="text-xs text-slate-500 dark:text-slate-400">Cambia el tema de la aplicación</p>
                        </div>
                      </div>
                      <button 
                        onClick={handleToggleDarkMode}
                        className={cn(
                          "w-12 h-6 rounded-full transition-all relative",
                          theme === 'dark' ? "bg-indigo-600" : "bg-slate-300"
                        )}
                      >
                        <div className={cn(
                          "absolute top-1 w-4 h-4 bg-white rounded-full transition-all",
                          theme === 'dark' ? "left-7" : "left-1"
                        )} />
                      </button>
                    </div>

                    <div className={cn('pt-8 mt-8 border-t border-slate-200 dark:border-slate-800', isMobile && mobileSubscreen !== 'danger' && 'hidden')}>
                      <h4 className="text-lg font-bold text-rose-600 dark:text-rose-400 mb-4">Zona de Peligro</h4>
                      <div className={cn('max-w-md p-4 bg-rose-50 dark:bg-rose-900/10 rounded-2xl border border-rose-100 dark:border-rose-900/30', isMobile ? 'flex flex-col items-start gap-3' : 'flex items-center justify-between')}>
                        <div>
                          <p className="font-bold text-rose-900 dark:text-rose-400">Eliminar todos los datos</p>
                          <p className="text-xs text-rose-600 dark:text-rose-500/70 mt-1">{isMobile ? 'Esta acción es irreversible.' : 'Esta acción no se puede deshacer.'}</p>
                        </div>
                        <button 
                          onClick={() => { setDeleteConfirmationName(''); setDeleteStep('selection'); setIsDeleteDataModalOpen(true); }}
                          className={cn('px-4 py-2 bg-rose-600 hover:bg-rose-700 text-white text-sm font-bold rounded-xl transition-colors', isMobile && 'min-h-11 w-full')}
                        >
                          Eliminar Datos
                        </button>
                      </div>
                    </div>
                  </div>
                </motion.div>
              )}

              {activeTab === 'categories' && (
                <motion.div
                  key="categories"
                  initial={{ opacity: 0, x: 10 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -10 }}
                  className="space-y-6"
                >
                  <h3 className="text-lg font-bold text-slate-900 dark:text-white">Gestionar Categorías</h3>
                  <div className="flex gap-2">
                    <input 
                      type="text"
                      placeholder="Nueva categoría..."
                      value={newCategory}
                      onChange={(e) => setNewCategory(e.target.value)}
                      className="flex-1 px-4 py-2.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl focus:ring-2 focus:ring-indigo-500 outline-none dark:text-white"
                    />
                    <button 
                      onClick={handleAddCategory}
                      className="bg-indigo-600 hover:bg-indigo-700 text-white px-4 py-2.5 rounded-xl font-bold flex items-center gap-2"
                    >
                      <Plus size={20} />
                      Agregar
                    </button>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    {categories.map((cat) => (
                      <div key={cat.id} className="flex items-center justify-between p-4 bg-slate-50 dark:bg-slate-800/50 rounded-2xl border border-slate-100 dark:border-slate-700 group">
                        <span className="font-bold text-slate-700 dark:text-slate-300">{cat.name}</span>
                        <button 
                          onClick={() => {
                            setCategoryToDelete(cat);
                            setIsDeleteCategoryModalOpen(true);
                          }}
                          className="text-slate-400 hover:text-rose-500 transition-colors p-1"
                        >
                          <Trash2 size={18} />
                        </button>
                      </div>
                    ))}
                  </div>
                </motion.div>
              )}

              {activeTab === 'owners' && (
                <motion.div
                  key="owners"
                  initial={{ opacity: 0, x: 10 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -10 }}
                >
                  <InventoryOwnersTab />
                </motion.div>
              )}

              {activeTab === 'prices' && (
                <motion.div
                  key="prices"
                  initial={{ opacity: 0, x: 10 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -10 }}
                  className="space-y-6"
                >
                  <h3 className="text-lg font-bold text-slate-900 dark:text-white">Rangos de Precio y Ganancia</h3>
                  <p className="text-sm text-slate-500 dark:text-slate-400">Define qué porcentaje de ganancia aplicar según el precio de compra del producto.</p>
                  
                  <div className="grid grid-cols-1 md:grid-cols-4 gap-3 items-end p-6 bg-slate-50 dark:bg-slate-800/50 rounded-2xl border border-slate-100 dark:border-slate-700">
                    <div>
                      <label className="block text-xs font-bold text-slate-400 uppercase mb-1.5">Desde ($)</label>
                      <input 
                        type="number"
                        value={newPriceRange.minPrice}
                        onChange={(e) => setNewPriceRange(prev => ({ ...prev, minPrice: Number(e.target.value) }))}
                        className="w-full px-4 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl outline-none dark:text-white"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-slate-400 uppercase mb-1.5">Hasta ($)</label>
                      <input 
                        type="number"
                        placeholder="Sin límite"
                        value={newPriceRange.maxPrice || ''}
                        onChange={(e) => setNewPriceRange(prev => ({ ...prev, maxPrice: e.target.value ? Number(e.target.value) : null }))}
                        className="w-full px-4 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl outline-none dark:text-white"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-slate-400 uppercase mb-1.5">Ganancia (%)</label>
                      <input 
                        type="number"
                        value={newPriceRange.markupPercent}
                        onChange={(e) => setNewPriceRange(prev => ({ ...prev, markupPercent: Number(e.target.value) }))}
                        className="w-full px-4 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl outline-none dark:text-white"
                      />
                    </div>
                    <button 
                      onClick={handleAddPriceRange}
                      className="bg-indigo-600 hover:bg-indigo-700 text-white px-4 py-2.5 rounded-xl font-bold flex items-center justify-center gap-2"
                    >
                      <Plus size={20} />
                      Agregar
                    </button>
                  </div>

                  <div className="overflow-x-auto rounded-2xl border border-slate-200 dark:border-slate-800">
                    <table className="w-full text-left">
                      <thead className="bg-slate-50 dark:bg-slate-800/50 text-slate-500 dark:text-slate-400 text-xs uppercase font-bold">
                        <tr>
                          <th className="px-6 py-4">Rango de Compra</th>
                          <th className="px-6 py-4">Ganancia Sugerida</th>
                          <th className="px-6 py-4 text-right">Acciones</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                        {priceRanges.map((range) => (
                          <tr key={range.id} className="text-sm hover:bg-slate-50 dark:hover:bg-slate-800/50">
                            <td className="px-6 py-4 dark:text-slate-300 font-medium">
                              {formatCurrency(range.minPrice)} {range.maxPrice ? `- ${formatCurrency(range.maxPrice)}` : 'en adelante'}
                            </td>
                            <td className="px-6 py-4">
                              <span className="bg-indigo-50 text-indigo-700 dark:bg-indigo-900/30 dark:text-indigo-400 px-2.5 py-1 rounded-lg font-black">
                                {range.markupPercent}%
                              </span>
                            </td>
                            <td className="px-6 py-4 text-right">
                              <button 
                                onClick={() => handleDeletePriceRange(range.id)}
                                className="text-slate-400 hover:text-rose-500 p-1"
                              >
                                <Trash2 size={18} />
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </motion.div>
              )}

              {activeTab === 'equipo' && isOwner && (
                <motion.div
                  key="equipo"
                  initial={{ opacity: 0, x: 10 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -10 }}
                >
                  <TeamTab />
                </motion.div>
              )}

              {activeTab === 'maintenance' && (
                <motion.div
                  key="maintenance"
                  initial={{ opacity: 0, x: 10 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -10 }}
                  className="space-y-6"
                >
                  <div>
                    <h3 className="text-lg font-bold text-slate-900 dark:text-white">Revisión de duplicados</h3>
                    <p className="mt-1 max-w-3xl text-sm text-slate-600 dark:text-slate-300">
                      Este análisis es de solo lectura. Muestra coincidencias exactas creadas con pocos segundos de diferencia para que compares sus datos y cobros asociados.
                      Compartir el identificador de una venta no alcanza para marcar cobros como duplicados: puede haber varios abonos válidos.
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-4 rounded-2xl border border-slate-200 bg-slate-50 p-4 dark:border-slate-700 dark:bg-slate-800/50">
                    <button
                      type="button"
                      onClick={async () => {
                        if (!user) return;
                        setDiagnosing(true);
                        setDiagReport(null);
                        try {
                          setDiagReport(await diagnoseDuplicates(user.uid));
                        } catch (error) {
                          showMessage(error instanceof Error ? error.message : 'No se pudo analizar los registros.', 'error');
                        } finally {
                          setDiagnosing(false);
                        }
                      }}
                      disabled={diagnosing || !user}
                      className="min-h-11 rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      {diagnosing ? 'Analizando…' : 'Analizar duplicados'}
                    </button>
                    <p className="text-sm text-slate-600 dark:text-slate-300">No se elimina ni modifica ningún registro desde Mantenimiento.</p>
                  </div>

                  {diagnosing && <p role="status" className="text-sm text-slate-500 dark:text-slate-400">Comparando ventas y movimientos de Caja…</p>}
                  {diagReport && (() => {
                    const salesCandidateCount = diagReport.salesGroups.reduce((count, group) => count + group.records.length, 0);
                    const cashCandidateCount = diagReport.cashFlowGroups.reduce((count, group) => count + group.records.length, 0);
                    return <div className="space-y-6">
                      <div className="flex flex-wrap items-end justify-between gap-3">
                        <div>
                          <h4 className="text-base font-bold text-slate-900 dark:text-white">Coincidencias para revisar</h4>
                          <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
                            Revisados: {diagReport.checkedSales.toLocaleString('es-AR')} ventas y {diagReport.checkedCashFlow.toLocaleString('es-AR')} movimientos.
                          </p>
                        </div>
                        <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">{diagReport.salesGroups.length + diagReport.cashFlowGroups.length} grupos · {salesCandidateCount + cashCandidateCount} registros candidatos</p>
                      </div>

                      {diagReport.salesGroups.length + diagReport.cashFlowGroups.length === 0 ? (
                        <div role="status" className="rounded-2xl border border-emerald-200 bg-emerald-50 p-5 text-sm font-semibold text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200">
                          No se encontraron coincidencias exactas que necesiten revisión.
                        </div>
                      ) : <>
                        <section aria-labelledby="duplicate-sales-heading" className="space-y-3">
                          <h5 id="duplicate-sales-heading" className="font-bold text-slate-900 dark:text-white">Ventas · {diagReport.salesGroups.length} grupos</h5>
                          {diagReport.salesGroups.map((group, index) => <details key={group.id} className="overflow-hidden rounded-2xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-900">
                            <summary className="min-h-12 cursor-pointer px-4 py-3 text-sm font-semibold text-slate-900 dark:text-white">Grupo {index + 1} · {group.records.length} tickets candidatos · {group.records[0]?.productName || 'Venta'}</summary>
                            <div className="overflow-x-auto border-t border-slate-200 dark:border-slate-700">
                              <table className="w-full min-w-[760px] text-left text-sm">
                                <thead className="bg-slate-50 text-xs text-slate-600 dark:bg-slate-800 dark:text-slate-300"><tr><th className="px-3 py-2">Fecha</th><th className="px-3 py-2">Ticket</th><th className="px-3 py-2">Cliente</th><th className="px-3 py-2">Producto y cantidad</th><th className="px-3 py-2">Total / estado</th><th className="px-3 py-2">Cobros asociados</th></tr></thead>
                                <tbody>{group.records.map(sale => {
                                  const payments = diagReport.cashFlowEntries.filter(entry => entry.saleId === sale.id);
                                  return <tr key={sale.id} className="border-t border-slate-100 align-top dark:border-slate-800">
                                    <td className="whitespace-nowrap px-3 py-3">{sale.date}</td>
                                    <td className="px-3 py-3 font-mono text-xs">{sale.id}</td>
                                    <td className="px-3 py-3">{sale.client || 'Sin cliente'}</td>
                                    <td className="px-3 py-3">{sale.items?.length ? sale.items.map(item => `${item.productName} × ${item.quantity}`).join(', ') : `${sale.productName} × ${sale.quantity}`}</td>
                                    <td className="whitespace-nowrap px-3 py-3">{formatCurrency(sale.total)} · {sale.status}</td>
                                    <td className="px-3 py-3">{payments.length ? payments.map(payment => <span key={payment.id} className="block">{payment.date} · {formatCurrency(payment.amount)} · {payment.paymentMethod} · {payment.status}</span>) : 'Sin movimientos vinculados'}</td>
                                  </tr>;
                                })}</tbody>
                              </table>
                            </div>
                          </details>)}
                        </section>

                        <section aria-labelledby="duplicate-cash-heading" className="space-y-3">
                          <h5 id="duplicate-cash-heading" className="font-bold text-slate-900 dark:text-white">Flujo de Caja · {diagReport.cashFlowGroups.length} grupos</h5>
                          {diagReport.cashFlowGroups.map((group, index) => <details key={group.id} className="overflow-hidden rounded-2xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-900">
                            <summary className="min-h-12 cursor-pointer px-4 py-3 text-sm font-semibold text-slate-900 dark:text-white">Grupo {index + 1} · {group.records.length} movimientos candidatos · {group.records[0]?.description || 'Movimiento'}</summary>
                            <div className="overflow-x-auto border-t border-slate-200 dark:border-slate-700">
                              <table className="w-full min-w-[760px] text-left text-sm">
                                <thead className="bg-slate-50 text-xs text-slate-600 dark:bg-slate-800 dark:text-slate-300"><tr><th className="px-3 py-2">Fecha</th><th className="px-3 py-2">Descripción / categoría</th><th className="px-3 py-2">Importe</th><th className="px-3 py-2">Medio / estado</th><th className="px-3 py-2">Origen</th><th className="px-3 py-2">Venta relacionada</th></tr></thead>
                                <tbody>{group.records.map(entry => {
                                  const sale = diagReport.salesEntries.find(item => item.id === entry.saleId);
                                  return <tr key={entry.id} className="border-t border-slate-100 align-top dark:border-slate-800">
                                    <td className="whitespace-nowrap px-3 py-3">{entry.date}</td>
                                    <td className="px-3 py-3">{entry.description}<span className="block text-xs text-slate-500">{entry.category}</span></td>
                                    <td className="whitespace-nowrap px-3 py-3">{formatCurrency(entry.amount)} · {entry.type}</td>
                                    <td className="px-3 py-3">{entry.paymentMethod}<span className="block text-xs text-slate-500">{entry.status}</span></td>
                                    <td className="px-3 py-3">{entry.source}</td>
                                    <td className="px-3 py-3">{sale ? `${sale.id} · ${sale.client || 'Sin cliente'} · ${sale.productName}` : entry.saleId || 'Sin venta vinculada'}</td>
                                  </tr>;
                                })}</tbody>
                              </table>
                            </div>
                          </details>)}
                        </section>
                        <p className="rounded-xl bg-amber-50 p-4 text-sm text-amber-900 dark:bg-amber-950/40 dark:text-amber-100">Una coincidencia es solo una señal. Confirmá la operación en su origen antes de corregirla; las ventas se revisan en <Link to="/ventas" className="font-semibold underline">Ventas</Link> y los movimientos en <Link to="/caja" className="font-semibold underline">Flujo de Caja</Link>. Las correcciones deben conservar los vínculos de stock, Caja y cuenta corriente, y dejar registro en Trazabilidad.</p>
                      </>}
                    </div>;
                  })()}
                </motion.div>
              )}
            </AnimatePresence>
          </fieldset>
        </div>
      </div>

      {/* Delete Category Modal */}
      <Modal 
        isOpen={isDeleteCategoryModalOpen} 
        onClose={() => setIsDeleteCategoryModalOpen(false)}
        title="Eliminar Categoría"
      >
        <div className="space-y-6">
          <p className="text-slate-600 dark:text-slate-400">
            ¿Estás seguro de eliminar la categoría "{categoryToDelete?.name}"?
          </p>
          <div className="flex gap-3">
            <button 
              onClick={() => handleDeleteCategory(true)}
              disabled={!canWriteBusiness}
              className="flex-1 px-4 py-2.5 bg-indigo-600 text-white font-semibold rounded-xl hover:bg-indigo-700 transition-all"
            >
              Eliminar y reasignar productos
            </button>
            <button 
              onClick={() => handleDeleteCategory(false)}
              disabled={!canWriteBusiness}
              className="flex-1 px-4 py-2.5 bg-rose-600 text-white font-semibold rounded-xl hover:bg-rose-700 transition-all"
            >
              Eliminar todo
            </button>
          </div>
        </div>
      </Modal>

      {/* Delete Data Modal */}
      <Modal
        isOpen={isDeleteDataModalOpen}
        onClose={() => { if (!isDeletingData) { setIsDeleteDataModalOpen(false); setDeleteConfirmationName(''); } }}
        title={deleteStep === 'selection' ? "Seleccionar datos a eliminar" : "Confirmar eliminación"}
      >
        {deleteStep === 'selection' ? (
          <div className="space-y-4">
            <label className="flex items-center gap-3 p-3 bg-slate-50 dark:bg-slate-800/50 rounded-xl border border-slate-100 dark:border-slate-700 cursor-pointer">
              <input type="checkbox" checked={Object.values(selectedModules).every(Boolean)} onChange={() => toggleModule('all')} className="w-5 h-5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500" />
              <span className="font-bold dark:text-white">Seleccionar todo</span>
            </label>
            <div className="grid grid-cols-1 gap-2">
              {[
                { id: 'products', label: 'Stock (productos)' },
                { id: 'sales', label: 'Ventas' },
                { id: 'cash_flow', label: 'Flujo de Caja' },
                { id: 'orders', label: 'Pedidos' },
                { id: 'catalog', label: 'Catálogo Público' },
                { id: 'history', label: 'Historial (stock intakes)' }
              ].map(mod => (
                <label key={mod.id} className="flex items-center gap-3 p-3 rounded-xl hover:bg-slate-50 dark:hover:bg-slate-800/50 cursor-pointer">
                  <input type="checkbox" checked={selectedModules[mod.id]} onChange={() => toggleModule(mod.id)} className="w-5 h-5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500" />
                  <span className="dark:text-slate-300">{mod.label}</span>
                </label>
              ))}
            </div>
            <div className="flex gap-3 pt-4">
              <button onClick={() => { setIsDeleteDataModalOpen(false); setDeleteConfirmationName(''); }} className="flex-1 px-4 py-2.5 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400 font-semibold rounded-xl hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors">Cancelar</button>
              <button onClick={() => setDeleteStep('confirmation')} disabled={!canWriteBusiness || !Object.values(selectedModules).some(Boolean)} className="flex-1 px-4 py-2.5 bg-indigo-600 text-white font-semibold rounded-xl hover:bg-indigo-700 shadow-lg shadow-indigo-500/20 transition-all disabled:opacity-50">Continuar</button>
            </div>
          </div>
        ) : (
          <div className="space-y-6">
            <div className="p-4 bg-rose-50 dark:bg-rose-900/20 text-rose-600 dark:text-rose-400 rounded-xl text-sm font-medium">
              Esta acción es irreversible. Los datos seleccionados serán eliminados permanentemente.
            </div>
            {isMobile && <label className="block space-y-2 text-sm font-semibold text-slate-800 dark:text-slate-200">
              <span>Escribí el nombre del negocio para confirmar: <strong>{businessName}</strong></span>
              <input autoComplete="off" value={deleteConfirmationName} onChange={(event) => setDeleteConfirmationName(event.target.value)} className="min-h-11 w-full rounded-xl border border-slate-300 bg-white px-3 dark:border-slate-700 dark:bg-slate-800" />
            </label>}
            <div className="flex gap-3">
              <button onClick={() => { setDeleteStep('selection'); setDeleteConfirmationName(''); }} className="flex-1 px-4 py-2.5 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400 font-semibold rounded-xl hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors">Volver</button>
              <button onClick={handleDeleteSelectedData} disabled={!canWriteBusiness || isDeletingData || (isMobile && !businessNameMatches)} className="flex-1 px-4 py-2.5 bg-rose-600 text-white font-semibold rounded-xl hover:bg-rose-700 shadow-lg shadow-rose-500/20 transition-all disabled:opacity-50 flex items-center justify-center gap-2">
                {isDeletingData ? <><div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" /> Eliminando...</> : 'Borrar seleccionado'}
              </button>
            </div>
          </div>
        )}
      </Modal>

      </>}
    </div>
  );
}
