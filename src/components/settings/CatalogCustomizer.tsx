import { useEffect, useMemo, useRef, useState } from 'react';
import { registerDirtyCheck } from '../../lib/buildRuntime';
import { ArrowDown, ArrowLeft, ArrowUp, BadgePercent, Building2, Check, ChevronRight, Copy, Download, ExternalLink, Eye, ImagePlus, LayoutGrid, MessageCircle, Plus, Share2, Sparkles, Trash2, Video, X } from 'lucide-react';
import type { CatalogConfig, Category, Product } from '../../types';
import { formatCurrency, roundPrice } from '../../lib/utils';
import { getCatalogShareUrl } from '../../lib/catalogShare';
import { createCatalogShareCardImage } from '../../lib/catalogShareCardImage';
import { getAllCategoryPhotoUrls, getCategoryPhotoUrls } from '../../lib/catalogCategoryPhotos';
import CatalogLivePreview from './CatalogLivePreview';
import { isCatalogSlugAvailable, isCatalogSlugConflict, normalizeCatalogSlug, suggestCatalogSlug, validateCatalogSlug } from '../../lib/catalogSlug';
import {
  CATALOG_SECTION_LABELS, CATALOG_THEME_OPTIONS, defaultCatalogPresentation,
  formatCatalogWhatsAppMessage, getCatalogHeroVideoOpacity, getCatalogOfferPrice, isSecureCatalogMediaUrl, moveCatalogSection,
  normalizeCatalogSections, type CatalogPresentation, type CatalogThemeId,
} from '../../lib/catalogPresentation';

type SectionId = 'theme' | 'cover' | 'sections' | 'offers' | 'display' | 'whatsapp' | 'business' | 'share';
interface Props {
  config: CatalogConfig;
  categories: Category[];
  products: Product[];
  canEdit: boolean;
  onSave: (updates: Partial<CatalogConfig>) => Promise<void>;
  onUploadCover: (file: File) => Promise<string>;
  onUploadLogo: (file: File) => Promise<string>;
  onUploadCategoryPhoto: (file: File) => Promise<string>;
  onUploadShareImage: (file: File) => Promise<string>;
  onUploadHeroVideo?: (file: File, onProgress: (progress: number) => void, signal: AbortSignal) => Promise<string>;
  onDeleteHeroVideo?: (url: string) => Promise<void>;
}

const unavailableHeroVideoUpload: NonNullable<Props['onUploadHeroVideo']> = async () => {
  throw new Error('No se pudo iniciar la carga del video.');
};
const ignoreHeroVideoDelete: NonNullable<Props['onDeleteHeroVideo']> = async () => undefined;

const GROUPS: Array<{ id: string; title: string; items: Array<{ id: SectionId; title: string; subtitle: string }> }> = [
  { id: 'design', title: 'Diseño', items: [
    { id: 'theme', title: 'Tema y ambientación', subtitle: 'Colores, temporada y efectos' },
    { id: 'cover', title: 'Portada', subtitle: 'Título, texto, foto y colores' },
    { id: 'sections', title: 'Secciones', subtitle: 'Orden y contenido del catálogo' },
  ] },
  { id: 'products', title: 'Productos y categorías', items: [
    { id: 'offers', title: 'Destacados y ofertas', subtitle: 'Productos, descuentos y vigencia' },
    { id: 'display', title: 'Qué se muestra', subtitle: 'Precios, disponibilidad y fotos de categorías' },
  ] },
  { id: 'orders', title: 'Pedidos y WhatsApp', items: [
    { id: 'whatsapp', title: 'WhatsApp y pedidos online', subtitle: 'Número, mensaje y vista previa del link' },
  ] },
  { id: 'public-data', title: 'Datos públicos', items: [
    { id: 'business', title: 'Identidad del negocio', subtitle: 'Nombre visible, logo, enlace, descripción y redes' },
    { id: 'share', title: 'Vista previa al compartir', subtitle: 'Imagen, título y descripción para WhatsApp' },
  ] },
];

const SECTION_ICONS = {
  theme: Sparkles,
  cover: ImagePlus,
  sections: LayoutGrid,
  offers: BadgePercent,
  display: Eye,
  whatsapp: MessageCircle,
  business: Building2,
  share: Share2,
} satisfies Record<SectionId, typeof Sparkles>;

const DEFAULT_SHARE_DESCRIPTION = 'Tecnología, perfumes y más. Mirá los productos, consultá precios y hacé tu pedido por WhatsApp.';

const ANNOUNCEMENT_COLOR_SUGGESTIONS = [
  { label: 'Negro', color: '#000000' },
  { label: 'Blanco', color: '#FFFFFF' },
  { label: 'Verde', color: '#15803D' },
  { label: 'Rojo', color: '#DC2626' },
  { label: 'Naranja', color: '#EA580C' },
] as const;

function normalize(config: CatalogConfig): CatalogPresentation {
  const defaults = defaultCatalogPresentation(config);
  return {
    ...defaults, ...config.presentation,
    sections: normalizeCatalogSections(config.presentation?.sections),
    schedules: config.presentation?.schedules ?? [],
    featuredProductIds: config.presentation?.featuredProductIds ?? [],
    offerProductIds: config.presentation?.offerProductIds ?? [],
    offerDiscountPercentByProduct: config.presentation?.offerDiscountPercentByProduct ?? {},
    ambience: { ...defaults.ambience, ...config.presentation?.ambience },
    whatsappMessageTemplate: config.presentation?.whatsappMessageTemplate ?? defaults.whatsappMessageTemplate,
    whatsappCatalogMessageTemplate: config.presentation?.whatsappCatalogMessageTemplate ?? defaults.whatsappCatalogMessageTemplate,
    whatsappSuperOfferOrderMessageTemplate: config.presentation?.whatsappSuperOfferOrderMessageTemplate ?? defaults.whatsappSuperOfferOrderMessageTemplate,
  };
}

function catalogConfigSignature(config: CatalogConfig, presentation: CatalogPresentation): string {
  const editableConfig = Object.fromEntries(
    Object.entries(config).filter(([key]) => !['id', 'ownerUid', 'updatedAt', 'presentation'].includes(key)),
  );
  return JSON.stringify({ ...editableConfig, presentation });
}

export default function CatalogCustomizer({ config, categories, products, canEdit, onSave, onUploadCover, onUploadLogo, onUploadCategoryPhoto, onUploadShareImage, onUploadHeroVideo = unavailableHeroVideoUpload, onDeleteHeroVideo = ignoreHeroVideoDelete }: Props) {
  const [draftConfig, setDraftConfig] = useState(config);
  const [draft, setDraft] = useState(() => normalize(config));
  const [section, setSection] = useState<SectionId | null>(null);
  const [activeGroup, setActiveGroup] = useState(GROUPS[0].id);
  const [coverImageOpen, setCoverImageOpen] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [scheduleTheme, setScheduleTheme] = useState<CatalogThemeId>('christmas');
  const [scheduleStart, setScheduleStart] = useState('');
  const [scheduleEnd, setScheduleEnd] = useState('');
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [shareImageBusy, setShareImageBusy] = useState(false);
  const [heroVideoBusy, setHeroVideoBusy] = useState(false);
  const [heroVideoProgress, setHeroVideoProgress] = useState(0);
  const [heroVideoFileName, setHeroVideoFileName] = useState('');
  const [shareCopied, setShareCopied] = useState(false);
  const [copyFeedbackKey, setCopyFeedbackKey] = useState(0);
  const copyFeedbackTimerRef = useRef<number | null>(null);
  const heroVideoAbortRef = useRef<AbortController | null>(null);
  const pendingHeroVideoUrlsRef = useRef(new Set<string>());
  const [error, setError] = useState('');
  const [slugTouched, setSlugTouched] = useState(false);
  const [slugAvailability, setSlugAvailability] = useState<{
    slug: string; state: 'checking' | 'available' | 'taken' | 'error'; suggestion?: string;
  } | null>(null);
  const baseline = useMemo(() => catalogConfigSignature(config, normalize(config)), [config]);
  const current = catalogConfigSignature(draftConfig, draft);
  const dirty = !saved && baseline !== current;
  useEffect(() => registerDirtyCheck('catalog-customizer', () => dirty && !saving), [dirty, saving]);
  useEffect(() => () => {
    if (copyFeedbackTimerRef.current !== null) window.clearTimeout(copyFeedbackTimerRef.current);
  }, []);
  useEffect(() => () => {
    heroVideoAbortRef.current?.abort();
    for (const url of pendingHeroVideoUrlsRef.current) void onDeleteHeroVideo(url).catch(() => undefined);
  }, [onDeleteHeroVideo]);
  const slugChanged = draftConfig.slug !== config.slug;
  const slugValidationError = validateCatalogSlug(draftConfig.slug);
  const savedCoverImage = draft.heroImageUrl || config.bannerUrl || '';
  const heroVideoOpacity = getCatalogHeroVideoOpacity(draft.heroVideo?.overlayOpacity);
  const heroVideoUrlError = draft.heroVideo?.url && !isSecureCatalogMediaUrl(draft.heroVideo.url)
    ? 'Usá una URL HTTPS directa al archivo de video.' : '';
  const heroPosterUrlError = draft.heroVideo?.posterUrl && !isSecureCatalogMediaUrl(draft.heroVideo.posterUrl)
    ? 'Usá una URL HTTPS para la imagen de portada del video.' : '';
  const publicUrl = getCatalogShareUrl(window.location.origin, config.slug);
  const filteredProducts = products.filter(product => product.name.toLocaleLowerCase('es-AR').includes(search.toLocaleLowerCase('es-AR')));
  const photo = (product: Product) => product.images?.[0] ?? product.imageUrl ?? '';
  const shareTitle = draft.shareCard?.title || `${draftConfig.businessName || 'Tu negocio'} | Catálogo online`;
  const shareDescription = draft.shareCard?.description || DEFAULT_SHARE_DESCRIPTION;
  const shareImage = draft.shareCard?.imageUrl || draft.heroImageUrl || config.bannerUrl || draftConfig.logoUrl || '';
  const renderCategoryPhotoEditor = (categoryId: string, label: string, productsForPhoto: Product[]) => {
    const selected = draftConfig.categoryPhotoOverrides?.[categoryId] ?? '';
    const productsWithPhoto = productsForPhoto.filter(product => photo(product));
    const previewPhotos = categoryId === 'all'
      ? getAllCategoryPhotoUrls(products, 4, selected || null, draftConfig.categoryPhotosEnabled !== false)
      : getCategoryPhotoUrls(categoryId, productsForPhoto, selected || null, draftConfig.categoryPhotosEnabled !== false);
    const selectedIsProductPhoto = productsForPhoto.some(product => photo(product) === selected);
    const imageSource = selected ? (selectedIsProductPhoto ? 'De un producto' : 'Subida por vos') : 'Automática';

    return <fieldset key={categoryId} className="space-y-2 border-b border-[var(--line)] py-3">
      <legend className="text-sm font-semibold">{label}</legend>
      <select aria-label={`Foto para ${label}`} value={selected} onChange={event => setCategoryPhoto(categoryId, event.target.value || null)} className="min-h-11 w-full rounded-xl border border-[var(--line)] bg-[var(--surface-raised)] px-3 text-sm">
        <option value="">Automática</option>
        {productsWithPhoto.map(product => <option key={product.id} value={photo(product)}>{product.name}</option>)}
        {selected && !selectedIsProductPhoto && <option value={selected}>Foto subida por vos</option>}
      </select>
      <div aria-label={`Vista previa de la categoría ${label}`} data-testid={categoryId === 'all' ? 'catalog-all-category-photo-preview' : `catalog-category-photo-preview-${categoryId}`} className="flex items-center gap-3 rounded-xl bg-[var(--surface-muted)] p-3">
        <span className="relative grid size-16 shrink-0 grid-cols-2 grid-rows-2 overflow-hidden rounded-full bg-[var(--brand-soft)]">
          {previewPhotos.length === 1 ? <img src={previewPhotos[0]} alt="" className="col-span-2 row-span-2 size-full object-cover"/> : previewPhotos.length > 1 ? previewPhotos.slice(0, 4).map((url, index) => <img key={`${url}-${index}`} src={url} alt="" className="size-full object-cover"/>) : <span className="col-span-2 row-span-2 grid place-items-center text-xl font-black text-[var(--brand-strong)]">{label.slice(0, 1)}</span>}
        </span>
        <span className="min-w-0"><span className="block text-sm font-semibold">{label}</span><span className="block text-xs text-[var(--ink-muted)]">{imageSource}</span></span>
      </div>
      <div className="flex flex-wrap gap-2">
        <label className="inline-flex min-h-10 cursor-pointer items-center gap-2 rounded-xl border border-[var(--line)] px-3 text-sm font-semibold"><ImagePlus size={16}/>Subir foto<input type="file" accept="image/jpeg,image/png,image/webp" disabled={!canEdit} className="sr-only" onChange={async event => {const file=event.target.files?.[0];if(!file)return;try{setCategoryPhoto(categoryId,await onUploadCategoryPhoto(file));setError('');}catch(reason){setError(reason instanceof Error?reason.message:'No se pudo subir la foto.');}finally{event.target.value='';}}}/></label>
        {selected && <button type="button" onClick={() => setCategoryPhoto(categoryId, null)} className="min-h-10 rounded-xl border border-[var(--line)] px-3 text-sm font-semibold">Volver a automática</button>}
      </div>
    </fieldset>;
  };

  useEffect(() => {
    const confirmExit = (event: BeforeUnloadEvent) => { if (dirty) { event.preventDefault(); event.returnValue = ''; } };
    window.addEventListener('beforeunload', confirmExit);
    return () => window.removeEventListener('beforeunload', confirmExit);
  }, [dirty]);

  useEffect(() => {
    if (!coverImageOpen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === 'Escape') setCoverImageOpen(false); };
    window.addEventListener('keydown', closeOnEscape);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', closeOnEscape);
    };
  }, [coverImageOpen]);

  useEffect(() => {
    const slug = draftConfig.slug.trim();
    if (validateCatalogSlug(slug)) {
      setSlugAvailability(null);
      return;
    }
    let active = true;
    const timer = window.setTimeout(() => {
      setSlugAvailability({ slug, state: 'checking' });
      void isCatalogSlugAvailable(slug, config.slug).then(async available => {
        if (!active) return;
        if (available) setSlugAvailability({ slug, state: 'available' });
        else {
          const suggestion = await suggestCatalogSlug(slug, config.slug).catch(() => undefined);
          if (active) setSlugAvailability({ slug, state: 'taken', suggestion });
        }
      }).catch(() => {
        if (active) setSlugAvailability({ slug, state: 'error' });
      });
    }, 300);
    return () => { active = false; window.clearTimeout(timer); };
  }, [draftConfig.slug]);

  const update = (changes: Partial<CatalogPresentation>) => { setDraft(value => ({ ...value, ...changes })); setSaved(false); };
  const updateConfig = (changes: Partial<CatalogConfig>) => { setDraftConfig(value => ({ ...value, ...changes })); setSaved(false); };
  const setCategoryPhoto = (categoryId: string, url: string | null) => {
    const overrides = { ...(draftConfig.categoryPhotoOverrides ?? {}) };
    if (url) overrides[categoryId] = url;
    else delete overrides[categoryId];
    updateConfig({ categoryPhotoOverrides: overrides });
  };
  const updateShareCard = (changes: NonNullable<CatalogPresentation['shareCard']>) => {
    update({ shareCard: { ...draft.shareCard, ...changes } });
  };
  const updateHeroVideo = (changes: Partial<NonNullable<CatalogPresentation['heroVideo']>>) => {
    update({ heroVideo: {
      url: draft.heroVideo?.url ?? '',
      posterUrl: draft.heroVideo?.posterUrl ?? '',
      overlayOpacity: draft.heroVideo?.overlayOpacity ?? 55,
      ...changes,
    } });
  };
  const uploadHeroVideo = async (file: File) => {
    const controller = new AbortController();
    heroVideoAbortRef.current = controller;
    setHeroVideoBusy(true);
    setHeroVideoProgress(0);
    setError('');
    try {
      const url = await onUploadHeroVideo(file, setHeroVideoProgress, controller.signal);
      const previousUrl = draft.heroVideo?.url;
      if (previousUrl && pendingHeroVideoUrlsRef.current.delete(previousUrl)) {
        void onDeleteHeroVideo(previousUrl).catch(() => undefined);
      }
      pendingHeroVideoUrlsRef.current.add(url);
      setHeroVideoFileName(file.name);
      updateHeroVideo({ url });
    } catch (reason) {
      if (reason instanceof DOMException && reason.name === 'AbortError') setError('Carga de video cancelada.');
      else setError(reason instanceof Error ? reason.message : 'No se pudo subir el video.');
    } finally {
      if (heroVideoAbortRef.current === controller) heroVideoAbortRef.current = null;
      setHeroVideoBusy(false);
      setHeroVideoProgress(0);
    }
  };
  const uploadShareImage = async (file: File) => {
    setShareImageBusy(true);
    setError('');
    try {
      const imageUrl = await onUploadShareImage(file);
      updateShareCard({ imageUrl });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'No se pudo preparar la imagen para compartir.');
    } finally {
      setShareImageBusy(false);
    }
  };
  const createShareImage = async () => {
    setShareImageBusy(true);
    setError('');
    try {
      const productImages = products.filter(product => photo(product)).slice(0, 4).map(product => photo(product));
      const blob = await createCatalogShareCardImage({
        businessName: draftConfig.businessName,
        logoUrl: draftConfig.logoUrl,
        productImageUrls: productImages,
        accentColor: draft.accentColor,
      });
      const file = new File([blob], 'catalogo-para-compartir.png', { type: blob.type });
      const imageUrl = await onUploadShareImage(file);
      updateShareCard({ imageUrl });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'No se pudo crear la tarjeta. Podés subir una imagen propia.');
    } finally {
      setShareImageBusy(false);
    }
  };
  const copyShareLink = async () => {
    try {
      await navigator.clipboard.writeText(publicUrl);
      setShareCopied(true);
      setCopyFeedbackKey(key => key + 1);
      setError('');
      if (copyFeedbackTimerRef.current !== null) window.clearTimeout(copyFeedbackTimerRef.current);
      copyFeedbackTimerRef.current = window.setTimeout(() => {
        setShareCopied(false);
        copyFeedbackTimerRef.current = null;
      }, 2500);
    } catch {
      setError('No se pudo copiar el enlace. Revisá los permisos del navegador.');
    }
  };
  const back = () => { setSection(null); setError(''); };
  const save = async () => {
    if (!dirty || saving || heroVideoBusy || !canEdit) return;
    if (heroVideoUrlError || heroPosterUrlError) {
      setActiveGroup('design');
      setSection('cover');
      setError(heroVideoUrlError || heroPosterUrlError);
      return;
    }
    setSaving(true); setSaved(false); setError('');
    try {
      if (slugChanged) {
        const validationError = validateCatalogSlug(draftConfig.slug);
        if (validationError) { setError(validationError); return; }
        if (!await isCatalogSlugAvailable(draftConfig.slug, config.slug)) {
          const suggestion = await suggestCatalogSlug(draftConfig.slug, config.slug).catch(() => undefined);
          setSlugAvailability({ slug: draftConfig.slug, state: 'taken', suggestion });
          setError('Ese link ya está en uso. Elegí una sugerencia y guardá de nuevo.');
          return;
        }
      }
      const savedConfig: CatalogConfig = {
        ...config,
        ...draftConfig,
        presentation: draft,
        welcomeMessage: draft.heroDescription,
        bannerColor: draft.heroColor,
        primaryColor: draft.accentColor,
        bannerUrl: draft.useBusinessCover ? draft.heroImageUrl || config.bannerUrl : null,
      };
      await onSave(savedConfig);
      setDraftConfig(savedConfig);
      setDraft(normalize(savedConfig));
      const savedVideoUrl = draft.heroVideo?.url ?? '';
      const urlsToDelete = [...pendingHeroVideoUrlsRef.current].filter(url => url !== savedVideoUrl);
      pendingHeroVideoUrlsRef.current.clear();
      const originalVideoUrl = config.presentation?.heroVideo?.url ?? '';
      if (originalVideoUrl && originalVideoUrl !== savedVideoUrl) urlsToDelete.push(originalVideoUrl);
      void Promise.allSettled([...new Set(urlsToDelete)].map(url => onDeleteHeroVideo(url)));
      setSaved(true);
    } catch (reason) {
      if (slugChanged && isCatalogSlugConflict(reason)) {
        const suggestion = await suggestCatalogSlug(draftConfig.slug, config.slug).catch(() => undefined);
        setSlugAvailability({ slug: draftConfig.slug, state: 'taken', suggestion });
        setError('Ese link ya está en uso. Elegí una sugerencia y guardá de nuevo.');
      } else setError(reason instanceof Error ? reason.message : 'No pudimos guardar los cambios. Intentá de nuevo.');
    }
    finally { setSaving(false); }
  };
  const addProduct = (target: 'featured' | 'offer', id: string) => {
    const key = target === 'featured' ? 'featuredProductIds' : 'offerProductIds';
    if (draft[key].includes(id)) return;
    update({ [key]: [...draft[key], id] });
    if (target === 'offer' && !draft.offerDiscountPercentByProduct[id]) update({ offerDiscountPercentByProduct: { ...draft.offerDiscountPercentByProduct, [id]: 10 } });
  };
  const removeProduct = (target: 'featured' | 'offer', id: string) => target === 'featured'
    ? update({ featuredProductIds: draft.featuredProductIds.filter(value => value !== id) })
    : update({ offerProductIds: draft.offerProductIds.filter(value => value !== id) });
  const sectionTitle = GROUPS.flatMap(group => group.items).find(item => item.id === section)?.title ?? 'Tu catálogo';
  const currentGroup = GROUPS.find(group => group.id === activeGroup) ?? GROUPS[0];

  return <section aria-label="Configuración del catálogo" className="relative min-h-[calc(100dvh-8rem)] pb-36 text-[var(--ink)] xl:pb-8">
    <header className="-mx-4 mb-5 flex items-center gap-3 border-b border-[var(--line)] px-4 py-3 sm:-mx-6 sm:px-6">
      {section && <button type="button" aria-label="Volver a configuración del catálogo" onClick={back} className="grid size-11 shrink-0 place-items-center rounded-full border border-[var(--line)] bg-[var(--surface-raised)]"><ArrowLeft size={19}/></button>}
      <div className="min-w-0 flex-1"><h2 className="truncate text-xl font-bold">{section ? sectionTitle : 'Tu catálogo'}</h2><p className="text-sm text-[var(--ink-muted)]">{section ? 'Configurá esta parte del catálogo' : 'Lo que ven tus clientes'}</p></div>
      {!section && <button type="button" role="switch" aria-label="Catálogo activo" aria-checked={draftConfig.enabled} onClick={() => updateConfig({ enabled: !draftConfig.enabled })} disabled={!canEdit} className={`h-8 w-14 rounded-full p-1 ${draftConfig.enabled ? 'bg-[var(--brand)]' : 'bg-[var(--line-strong)]'}`}><span className={`block size-6 rounded-full bg-white transition-transform ${draftConfig.enabled ? 'translate-x-6' : ''}`}/></button>}
    </header>

    {!section && <div className="mb-6 flex flex-col gap-3 border-b border-[var(--line)] pb-5 sm:flex-row sm:items-center">
      <div className="min-w-0 flex-1"><p className="text-sm font-semibold">Catálogo publicado</p><p className="truncate text-sm text-[var(--ink-muted)]">{publicUrl.replace(/^https?:\/\//, '')}</p></div>
      <div className="flex flex-wrap gap-2">
        <span className={`inline-flex min-h-11 items-center rounded-xl px-3 text-sm font-semibold ${draftConfig.enabled ? 'bg-[var(--surface-2)] text-[var(--ink)]' : 'bg-[var(--surface-2)] text-[var(--ink-muted)]'}`}>{draftConfig.enabled ? 'Activo' : 'Inactivo'}</span>
        <button type="button" onClick={() => void copyShareLink()} aria-label={shareCopied ? 'Enlace copiado' : 'Copiar enlace'} className={`flex min-h-11 min-w-36 items-center justify-center gap-2 rounded-xl border px-3 text-sm font-semibold transition-colors duration-200 ${shareCopied ? 'border-[var(--success-line)] bg-[var(--success-surface)] text-[var(--success-ink)]' : 'border-[var(--line)]'}`}><span aria-live="polite" className="inline-flex items-center gap-2">{shareCopied ? <Check key={copyFeedbackKey} size={16} className="catalog-copy-check"/> : <Copy size={16} />}{shareCopied ? '¡Enlace copiado!' : 'Copiar enlace'}</span></button>
        <button type="button" onClick={() => { if (navigator.share) void navigator.share({ title: draftConfig.businessName, url: publicUrl }); else void copyShareLink(); }} className="flex min-h-11 items-center justify-center gap-2 rounded-xl border border-[var(--line)] px-3 text-sm font-semibold"><Share2 size={16}/>Compartir</button>
        <a href={publicUrl} target="_blank" rel="noreferrer" aria-label="Abrir catálogo publicado" title="Abrir catálogo publicado" className="flex min-h-11 items-center justify-center gap-2 rounded-xl border border-[var(--line)] px-3 text-sm font-semibold"><ExternalLink size={16}/>Abrir publicado</a>
      </div>
    </div>}

    <nav aria-label="Secciones de Catálogo online" className="mb-6 grid grid-cols-2 gap-2 border-b border-[var(--line)] pb-4 md:grid-cols-4">
      {GROUPS.map(group => <button key={group.id} type="button" aria-current={activeGroup === group.id ? 'page' : undefined} onClick={() => { setActiveGroup(group.id); setSection(null); }} className={`flex min-h-12 w-full items-center justify-center whitespace-normal rounded-xl border px-2 py-2 text-center text-sm font-semibold leading-tight ${activeGroup === group.id ? 'border-[var(--brand)] bg-[var(--brand-soft)] text-[var(--brand-strong)]' : 'border-[var(--line)] bg-[var(--surface-raised)]'}`}>{group.title}</button>)}
    </nav>

    <button type="button" onClick={() => setPreviewOpen(true)} className="mb-6 flex min-h-14 w-full items-center gap-3 rounded-xl border border-[var(--line)] px-4 text-left xl:hidden">
      <Eye size={19} className="shrink-0 text-[var(--brand-strong)]"/>
      <span className="min-w-0 flex-1"><span className="block text-sm font-semibold">Vista previa del catálogo</span><span className="block text-sm text-[var(--ink-muted)]">Abrila a pantalla completa</span></span>
      <ChevronRight size={18} className="shrink-0 text-[var(--ink-muted)]"/>
    </button>

    {!section ? <div className="grid gap-8 xl:grid-cols-[minmax(0,1.1fr)_minmax(360px,.9fr)]">
      <section aria-label={currentGroup.title} className="min-w-0 space-y-3">
        <div><h3 className="text-lg font-semibold text-[var(--ink)]">{currentGroup.title}</h3><p className="mt-1 text-sm text-[var(--ink-muted)]">Elegí qué querés ajustar.</p></div>
        <div className="divide-y divide-[var(--line)] border-y border-[var(--line)]">{currentGroup.items.map(item => {const Icon=SECTION_ICONS[item.id];return <button key={item.id} type="button" onClick={() => setSection(item.id)} className="flex min-h-[68px] w-full items-center gap-3 py-3 text-left"><span className="grid size-10 shrink-0 place-items-center rounded-lg bg-[var(--surface-2)] text-[var(--ink-muted)]"><Icon size={19}/></span><span className="min-w-0 flex-1"><span className="block text-sm font-semibold">{item.title}</span><span className="mt-0.5 block text-sm text-[var(--ink-muted)]">{item.subtitle}</span></span><ChevronRight size={18} className="shrink-0 text-[var(--ink-muted)]"/></button>;})}</div>
      </section>
      <CatalogLivePreview config={draftConfig} presentation={draft} categories={categories} products={products} fullScreenOpen={previewOpen} onFullScreenOpenChange={setPreviewOpen}/>
    </div> : <div className="grid gap-8 xl:grid-cols-[minmax(0,1.1fr)_minmax(360px,.9fr)]">
      <div className="min-w-0 space-y-4">
        {currentGroup.items.length > 1 && <nav aria-label={`Más opciones de ${currentGroup.title}`} className="flex flex-wrap gap-2 border-b border-[var(--line)] pb-3">
          {currentGroup.items.map(item => <button key={item.id} type="button" aria-current={section === item.id ? 'page' : undefined} onClick={() => setSection(item.id)} className={`min-h-11 rounded-lg border px-3 text-sm font-semibold ${section === item.id ? 'border-[var(--brand)] bg-[var(--brand-soft)] text-[var(--brand-strong)]' : 'border-[var(--line)] bg-[var(--surface-raised)]'}`}>{item.title}</button>)}
        </nav>}
        {section==='theme'&&<><p className="text-sm text-[var(--ink-muted)]">Elegí un tema y su ambientación; la temporada aporta sus colores y adornos.</p><div className="grid grid-cols-2 gap-2 sm:grid-cols-3">{CATALOG_THEME_OPTIONS.map(item=><button key={item.id} type="button" aria-pressed={draft.theme===item.id} onClick={()=>update({theme:item.id,heroColor:item.heroColor,accentColor:item.accentColor,heroTitle:item.title,heroDescription:item.description})} className={`min-h-12 rounded-xl border px-3 text-left text-sm font-semibold ${draft.theme===item.id?'border-[var(--brand)] bg-[var(--brand-soft)]':'border-[var(--line)]'}`}><span className="mr-2 inline-block size-3 rounded-full" style={{background:item.accentColor}}/>{item.label}</button>)}</div><label className="block text-sm font-semibold">Intensidad<select value={draft.ambience.intensity} onChange={event=>update({ambience:{...draft.ambience,intensity:event.target.value as CatalogPresentation['ambience']['intensity']}})} className="mt-1 min-h-12 w-full rounded-xl border border-[var(--line)] bg-[var(--surface-raised)] px-3"><option value="soft">Suave</option><option value="normal">Normal</option><option value="party">Fiesta</option></select></label><label className="block text-sm font-semibold">Texto de la cinta de anuncios<input value={draft.ambience.announcementText} maxLength={120} onChange={event=>update({ambience:{...draft.ambience,announcementText:event.target.value}})} className="mt-1 min-h-12 w-full rounded-xl border border-[var(--line)] bg-[var(--surface-raised)] px-3"/></label><div className="space-y-3 rounded-xl border border-[var(--line)] p-3"><label className="block text-sm font-semibold">Color de la cinta<select aria-label="Color de la cinta" value={draftConfig.announcementColor ? 'custom' : 'auto'} onChange={event=>updateConfig({announcementColor:event.target.value==='auto'?null:(draftConfig.announcementColor||draft.accentColor)})} className="mt-1 min-h-12 w-full rounded-xl border border-[var(--line)] bg-[var(--surface-raised)] px-3"><option value="auto">Automático</option><option value="custom">Elegir un color</option></select></label>{draftConfig.announcementColor&&<><label className="flex min-h-12 items-center gap-3 text-sm font-semibold">Color elegido<input aria-label="Elegir color de la cinta" type="color" value={draftConfig.announcementColor} onChange={event=>updateConfig({announcementColor:event.target.value.toUpperCase()})} className="ml-auto h-11 w-16 rounded-lg border border-[var(--line)] p-1"/></label><div aria-label="Sugerencias de color" className="grid min-w-0 grid-cols-2 gap-2 sm:grid-cols-4">{[...ANNOUNCEMENT_COLOR_SUGGESTIONS,{label:'Color principal',color:draft.accentColor}].map(item=><button key={item.label} type="button" aria-label={item.label} aria-pressed={draftConfig.announcementColor?.toUpperCase()===item.color.toUpperCase()} title={item.label} onClick={()=>updateConfig({announcementColor:item.color.toUpperCase()})} className="flex min-h-11 min-w-0 flex-wrap items-center justify-center gap-2 rounded-lg border border-[var(--line)] px-2 py-2 text-center text-xs font-semibold leading-tight"><span aria-hidden="true" className="size-5 shrink-0 rounded-full border border-black/20" style={{backgroundColor:item.color}}/>{item.label}</button>)}</div></>}<p className="text-xs text-[var(--ink-muted)]">Automático usa el color principal. El color del texto se ajusta para mantener un contraste mínimo de 4,5:1.</p></div><div className="grid gap-2 sm:grid-cols-2">{([['animatedEffects','Efectos animados'],['headerDecoration','Adorno del encabezado'],['productDecoration','Decoración de productos'],['countdown','Cuenta regresiva'],['themedFont','Tipografía del tema'],['welcomeCard','Cartel de bienvenida']] as const).map(([key,label])=><label key={key} className="flex min-h-12 items-center gap-3 rounded-xl border border-[var(--line)] px-3 text-sm font-medium"><input type="checkbox" checked={draft.ambience[key]} onChange={event=>update({ambience:{...draft.ambience,[key]:event.target.checked}})} className="size-5 accent-[var(--brand)]"/>{label}</label>)}</div><div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2"><label className="block min-w-0 text-sm font-semibold sm:col-span-2">Tema<select aria-label="Programar tema" value={scheduleTheme} onChange={event=>setScheduleTheme(event.target.value as CatalogThemeId)} className="mt-1 block min-h-12 w-full min-w-0 max-w-full rounded-lg border border-[var(--line)] bg-[var(--surface-raised)] px-3">{CATALOG_THEME_OPTIONS.filter(item=>item.id!=='normal'&&item.id!=='custom').map(item=><option key={item.id} value={item.id}>{item.label}</option>)}</select></label><label className="block min-w-0 text-sm font-semibold">Desde<input aria-label="Tema desde" type="date" value={scheduleStart} onChange={event=>setScheduleStart(event.target.value)} className="mt-1 block min-h-12 w-full min-w-0 max-w-full rounded-lg border border-[var(--line)] bg-[var(--surface-raised)] px-3"/></label><label className="block min-w-0 text-sm font-semibold">Hasta<input aria-label="Tema hasta" type="date" value={scheduleEnd} onChange={event=>setScheduleEnd(event.target.value)} className="mt-1 block min-h-12 w-full min-w-0 max-w-full rounded-lg border border-[var(--line)] bg-[var(--surface-raised)] px-3"/></label></div><button type="button" onClick={()=>{if(!scheduleStart||!scheduleEnd||scheduleEnd<scheduleStart){setError('Elegí un período válido para programar el tema.');return;}update({schedules:[...draft.schedules,{id:crypto.randomUUID(),theme:scheduleTheme,startDate:scheduleStart,endDate:scheduleEnd}]});setError('');}} className="min-h-11 rounded-xl border border-[var(--line)] px-4 text-sm font-semibold">+ Agregar fecha</button>{draft.schedules.map(item=><div key={item.id} className="flex min-h-12 items-center border-b border-[var(--line)] text-sm"><span className="flex-1">{item.theme} · {item.startDate} al {item.endDate}</span><button type="button" aria-label="Eliminar tema programado" onClick={()=>update({schedules:draft.schedules.filter(row=>row.id!==item.id)})} className="grid size-11 place-items-center"><Trash2 size={17}/></button></div>)}</>}
        {section==='cover'&&<div className="space-y-4">
          <label className="block text-sm font-semibold">Título<input value={draft.heroTitle} maxLength={90} onChange={event=>update({heroTitle:event.target.value})} className="mt-1 min-h-12 w-full rounded-xl border border-[var(--line)] bg-[var(--surface-raised)] px-3"/></label>
          <label className="block text-sm font-semibold">Descripción<textarea value={draft.heroDescription} maxLength={240} onChange={event=>update({heroDescription:event.target.value})} className="mt-1 min-h-24 w-full rounded-xl border border-[var(--line)] bg-[var(--surface-raised)] p-3"/></label>
          <div className="grid grid-cols-2 gap-3"><label className="text-sm font-semibold">Color de portada<input type="color" value={draft.heroColor} onChange={event=>update({heroColor:event.target.value})} className="mt-1 h-12 w-full rounded-lg border border-[var(--line)] p-1"/></label><label className="text-sm font-semibold">Color principal<input type="color" value={draft.accentColor} onChange={event=>update({accentColor:event.target.value})} className="mt-1 h-12 w-full rounded-lg border border-[var(--line)] p-1"/></label></div>
          <label className="flex min-h-12 items-center gap-3 rounded-xl border border-[var(--line)] px-3 text-sm font-semibold"><input type="checkbox" checked={draft.useBusinessCover} onChange={event=>update({useBusinessCover:event.target.checked})} className="size-5 accent-[var(--brand)]"/>Usar foto en la portada</label>
          <div className="flex flex-wrap gap-2">
            <label className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-xl border border-[var(--line)] px-3 text-sm font-semibold"><ImagePlus size={17}/>{savedCoverImage?'Cambiar foto':'Subir foto'}<input type="file" accept="image/jpeg,image/png,image/webp" disabled={!canEdit} className="sr-only" onChange={async event=>{const file=event.target.files?.[0];if(!file)return;try{update({heroImageUrl:await onUploadCover(file),useBusinessCover:true});setError('');}catch(reason){setError(reason instanceof Error?reason.message:'No se pudo subir la foto.');}finally{event.target.value='';}}}/></label>
            {savedCoverImage&&<><button type="button" onClick={()=>setCoverImageOpen(true)} className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-[var(--line)] px-3 text-sm font-semibold"><Eye size={17}/>Ver foto</button><button type="button" onClick={()=>{try{const imageUrl=new URL(savedCoverImage,window.location.href);const mimeType=savedCoverImage.startsWith('data:')?savedCoverImage.slice(5,savedCoverImage.indexOf(';')).toLowerCase():'';const pathExtension=imageUrl.pathname.split('.').pop()?.toLowerCase()??'';const extension=mimeType==='image/jpeg'?'jpg':mimeType==='image/png'?'png':mimeType==='image/webp'?'webp':['jpg','jpeg','png','webp'].includes(pathExtension)?pathExtension:'webp';const fileName='portada-catalogo.'+(extension==='jpeg'?'jpg':extension);if(imageUrl.protocol==='http:'||imageUrl.protocol==='https:')imageUrl.searchParams.set('download',fileName);else if(imageUrl.protocol!=='data:'&&imageUrl.protocol!=='blob:')throw new Error('Formato de imagen no compatible para descargar.');const anchor=document.createElement('a');anchor.href=imageUrl.toString();anchor.download=fileName;anchor.rel='noopener';document.body.appendChild(anchor);anchor.click();anchor.remove();setError('');}catch(reason){setError(reason instanceof Error?reason.message:'No se pudo descargar la foto guardada.');}}} className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-[var(--line)] px-3 text-sm font-semibold"><Download size={17}/>Descargar imagen guardada</button></>}
          </div>
          <p className="text-xs text-[var(--ink-muted)]">Usá la vista previa y alterná entre escritorio y celular para comparar el recorte antes de publicar.</p>
          <fieldset className="space-y-3 border-t border-[var(--line)] pt-4">
            <legend className="px-1 text-sm font-semibold">Video de fondo (opcional)</legend>
            <p className="text-xs leading-relaxed text-[var(--ink-muted)]">Adjuntá un video MP4 o WebM de hasta 50 MB desde este dispositivo. También podés seguir usando una URL HTTPS externa.</p>
            <div className="flex flex-wrap items-center gap-2">
              <label className="inline-flex min-h-12 cursor-pointer items-center justify-center gap-2 rounded-xl border border-[var(--line)] px-4 text-sm font-semibold">
                <Video size={17}/>{heroVideoBusy ? 'Subiendo video…' : draft.heroVideo?.url ? 'Reemplazar video' : 'Adjuntar video'}
                <input type="file" accept="video/mp4,video/webm,.mp4,.webm" disabled={!canEdit || heroVideoBusy} className="sr-only" onChange={event => {const file=event.target.files?.[0];if(file)void uploadHeroVideo(file);event.target.value='';}}/>
              </label>
              {heroVideoBusy && <button type="button" onClick={() => heroVideoAbortRef.current?.abort()} className="min-h-12 rounded-xl border border-[var(--line)] px-4 text-sm font-semibold">Cancelar carga</button>}
              {draft.heroVideo?.url && <button type="button" disabled={heroVideoBusy} onClick={() => {updateHeroVideo({url:''});setHeroVideoFileName('');}} className="min-h-12 rounded-xl border border-[var(--line)] px-4 text-sm font-semibold disabled:opacity-50">Quitar video</button>}
            </div>
            {heroVideoBusy && <div role="status" className="space-y-1">
              <div role="progressbar" aria-label="Progreso de carga del video" aria-valuemin={0} aria-valuemax={100} aria-valuenow={heroVideoProgress} className="h-2 overflow-hidden rounded-full bg-[var(--surface-2)]"><div className="h-full rounded-full bg-[var(--brand)] transition-[width]" style={{width:`${heroVideoProgress}%`}}/></div>
              <p className="text-xs text-[var(--ink-muted)]">Subiendo video… {heroVideoProgress}%</p>
            </div>}
            {draft.heroVideo?.url && <p role="status" className="break-all text-xs text-[var(--ink-muted)]">{heroVideoFileName ? `${heroVideoFileName} listo para publicar.` : 'Hay un video configurado para la portada.'} Guardá los cambios para publicarlo.</p>}
            <label className="block text-sm font-semibold">O pegá una URL HTTPS directa
              <input type="url" inputMode="url" autoComplete="url" value={draft.heroVideo?.url ?? ''} placeholder="https://…/video.mp4" aria-invalid={Boolean(heroVideoUrlError)} disabled={heroVideoBusy} onChange={event => {setHeroVideoFileName('');updateHeroVideo({ url: event.target.value });}} className="mt-1 min-h-12 w-full rounded-xl border border-[var(--line)] bg-[var(--surface-raised)] px-3 font-normal disabled:opacity-60"/>
            </label>
            {heroVideoUrlError && <p role="alert" className="text-xs text-[var(--danger-ink)]">{heroVideoUrlError}</p>}
            <label className="block text-sm font-semibold">Imagen de respaldo (opcional)
              <input type="url" inputMode="url" autoComplete="url" value={draft.heroVideo?.posterUrl ?? ''} placeholder="https://…/portada.jpg" aria-invalid={Boolean(heroPosterUrlError)} onChange={event => updateHeroVideo({ posterUrl: event.target.value })} className="mt-1 min-h-12 w-full rounded-xl border border-[var(--line)] bg-[var(--surface-raised)] px-3 font-normal"/>
            </label>
            {heroPosterUrlError && <p role="alert" className="text-xs text-[var(--danger-ink)]">{heroPosterUrlError}</p>}
            <label className="block text-sm font-semibold">Oscurecimiento para leer el texto
              <span className="mt-2 flex items-center gap-3">
                <input type="range" min="20" max="80" step="5" value={heroVideoOpacity} aria-label="Opacidad de la capa oscura del video" onChange={event => updateHeroVideo({ overlayOpacity: Number(event.target.value) })} className="min-w-0 flex-1 accent-[var(--brand)]"/>
                <output className="w-10 text-right text-sm tabular-nums">{heroVideoOpacity}%</output>
              </span>
            </label>
            <p className="text-xs leading-relaxed text-[var(--ink-muted)]">Si no se reproduce el video, se conserva la portada o la imagen de respaldo. Los videos adjuntos se guardan en RivaStock; también podés usar un archivo alojado en otro servicio.</p>
          </fieldset>
        </div>}{section==='sections'&&<div className="space-y-2"><p className="text-sm text-[var(--ink-muted)]">Activá y ordená las secciones que ven tus clientes.</p>{draft.sections.map((row,index)=><div key={row.id} className="flex min-h-[58px] items-center gap-2 border-b border-[var(--line)]"><input type="checkbox" aria-label={`Mostrar ${CATALOG_SECTION_LABELS[row.id]}`} checked={row.visible} onChange={event=>update({sections:draft.sections.map(item=>item.id===row.id?{...item,visible:event.target.checked}:item)})} className="size-5 accent-[var(--brand)]"/><span className="min-w-0 flex-1 text-sm font-semibold">{CATALOG_SECTION_LABELS[row.id]}</span><button type="button" aria-label={`Subir ${CATALOG_SECTION_LABELS[row.id]}`} disabled={!index} onClick={()=>update({sections:moveCatalogSection(draft.sections,row.id,-1)})} className="grid size-11 place-items-center"><ArrowUp size={17}/></button><button type="button" aria-label={`Bajar ${CATALOG_SECTION_LABELS[row.id]}`} disabled={index===draft.sections.length-1} onClick={()=>update({sections:moveCatalogSection(draft.sections,row.id,1)})} className="grid size-11 place-items-center"><ArrowDown size={17}/></button></div>)}</div>}
        {section==='offers'&&<div className="min-w-0 space-y-5"><fieldset className="min-w-0 space-y-3"><legend className="mb-2 text-sm font-semibold">Productos destacados</legend><div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-3">{(['manual','best_selling','category'] as const).map(mode=><button key={mode} type="button" aria-pressed={draft.featuredMode===mode} onClick={()=>update({featuredMode:mode})} className={`flex min-h-12 min-w-0 items-center justify-center whitespace-normal rounded-xl border px-2 py-2 text-center text-sm font-semibold leading-tight ${draft.featuredMode===mode?'border-[var(--brand)] bg-[var(--brand-soft)]':'border-[var(--line)]'}`}>{mode==='manual'?'A mano':mode==='best_selling'?'Más vendidos':'Una categoría'}</button>)}</div>{draft.featuredMode==='category'?<select aria-label="Categoría destacada" value={draft.featuredCategoryId??''} onChange={event=>update({featuredCategoryId:event.target.value||null})} className="min-h-12 w-full rounded-xl border border-[var(--line)] bg-[var(--surface-raised)] px-3">{categories.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</select>:<><input aria-label="Buscar productos destacados" value={search} onChange={event=>setSearch(event.target.value)} placeholder="Buscar y agregar producto" className="min-h-12 w-full rounded-xl border border-[var(--line)] bg-[var(--surface-raised)] px-3"/><div className="flex flex-wrap gap-2">{draft.featuredProductIds.map(id=>{const product=products.find(item=>item.id===id);return product&&<span key={id} className="flex items-center gap-2 rounded-full border border-[var(--line)] py-1 pl-1 pr-2 text-xs font-semibold"><span className="size-8 overflow-hidden rounded-full bg-[var(--surface-muted)]">{photo(product)&&<img src={photo(product)} alt="" className="size-full object-cover"/>}</span>{product.name}<button type="button" aria-label={`Quitar ${product.name} de destacados`} onClick={()=>removeProduct('featured',id)} className="grid size-8 place-items-center"><Trash2 size={14}/></button></span>;})}</div><div className="max-h-48 overflow-y-auto rounded-xl border border-[var(--line)]">{filteredProducts.map(product=><button key={product.id} type="button" onClick={()=>addProduct('featured',product.id)} disabled={draft.featuredProductIds.includes(product.id)} className="flex min-h-12 w-full items-center gap-2 border-b border-[var(--line)] px-2 text-left text-sm disabled:opacity-50"><span className="size-9 overflow-hidden rounded-lg bg-[var(--surface-muted)]">{photo(product)&&<img src={photo(product)} alt="" loading="lazy" className="size-full object-cover"/>}</span><span className="flex-1 truncate">{product.name}</span><Plus size={17}/></button>)}</div></>}</fieldset><fieldset className="min-w-0 space-y-3"><legend className="text-sm font-semibold">Ofertas</legend><label className="block text-sm font-medium">Terminan el<input aria-label="Terminan el" type="datetime-local" value={draft.offerEndsAt?.slice(0,16)??''} onChange={event=>update({offerEndsAt:event.target.value?new Date(event.target.value).toISOString():null})} className="mt-1 block min-h-12 w-full min-w-0 max-w-full rounded-xl border border-[var(--line)] bg-[var(--surface-raised)] px-3"/></label><input aria-label="Buscar productos en oferta" value={search} onChange={event=>setSearch(event.target.value)} placeholder="Buscar producto en oferta" className="min-h-12 w-full rounded-xl border border-[var(--line)] bg-[var(--surface-raised)] px-3"/><div className="overflow-hidden rounded-xl border border-[var(--line)]">{draft.offerProductIds.map(id=>{const product=products.find(item=>item.id===id);if(!product)return null;const discount=draft.offerDiscountPercentByProduct[id]??10;const sale=getCatalogOfferPrice(product.salePrice,discount)??roundPrice(product.salePrice);return <div key={id} className="space-y-2 border-b border-[var(--line)] p-3"><div className="flex items-center gap-2"><span className="size-12 overflow-hidden rounded-xl bg-[var(--surface-muted)]">{photo(product)&&<img src={photo(product)} alt="" loading="lazy" className="size-full object-cover"/>}</span><span className="min-w-0 flex-1"><span className="block truncate text-sm font-semibold">{product.name}</span><span className="text-xs text-[var(--ink-muted)]"><s>{formatCurrency(roundPrice(product.salePrice))}</s> → <b className="text-[var(--danger-ink)]">{formatCurrency(sale)}</b></span></span><button type="button" aria-label={`Quitar oferta de ${product.name}`} onClick={()=>removeProduct('offer',id)} className="grid size-11 place-items-center"><Trash2 size={17}/></button></div><div className="flex items-center gap-2"><span className="flex-1 text-sm">Descuento</span><button type="button" aria-label={`Bajar descuento de ${product.name}`} onClick={()=>update({offerDiscountPercentByProduct:{...draft.offerDiscountPercentByProduct,[id]:Math.max(1,discount-1)}})} className="grid size-11 place-items-center rounded-xl border border-[var(--line)]">−</button><span className="min-w-16 text-center font-bold">{discount} %</span><button type="button" aria-label={`Subir descuento de ${product.name}`} onClick={()=>update({offerDiscountPercentByProduct:{...draft.offerDiscountPercentByProduct,[id]:Math.min(90,discount+1)}})} className="grid size-11 place-items-center rounded-xl border border-[var(--line)]">+</button></div></div>;})}{filteredProducts.filter(product=>!draft.offerProductIds.includes(product.id)).slice(0,10).map(product=><button key={product.id} type="button" onClick={()=>addProduct('offer',product.id)} className="flex min-h-12 w-full items-center gap-2 border-b border-[var(--line)] px-3 text-left text-sm"><span className="flex-1 truncate">{product.name}</span><Plus size={17}/></button>)}</div></fieldset></div>}
        {section==='display'&&<div className="space-y-2">{([['showPrices','Mostrar precios'],['showStock','Mostrar disponibilidad'],['showStockQuantity','Mostrar cantidad disponible'],['showOutOfStock','Mostrar productos sin stock']] as const).map(([key,label])=><label key={key} className="flex min-h-[60px] items-center gap-3 border-b border-[var(--line)] text-sm font-semibold"><input type="checkbox" checked={draftConfig[key]} onChange={event=>updateConfig({[key]:event.target.checked})} className="size-5 accent-[var(--brand)]"/>{label}</label>)}<label className="flex min-h-[60px] items-center gap-3 border-b border-[var(--line)] text-sm font-semibold"><input type="checkbox" checked={draftConfig.categoryPhotosEnabled ?? true} onChange={event=>updateConfig({categoryPhotosEnabled:event.target.checked})} className="size-5 accent-[var(--brand)]"/>Mostrar foto en las categorías</label>{renderCategoryPhotoEditor('all','Todos',products)}{categories.map(category=>renderCategoryPhotoEditor(category.id,category.name,products.filter(product=>product.categoryId===category.id)))}<label className="flex min-h-[60px] items-center gap-3 border-b border-[var(--line)] text-sm font-semibold"><input type="checkbox" checked={draft.showProductsWithoutPhoto} onChange={event=>update({showProductsWithoutPhoto:event.target.checked})} className="size-5 accent-[var(--brand)]"/>Mostrar productos sin foto</label></div>}
        {section==='whatsapp'&&<div className="space-y-4"><div className="rounded-2xl bg-emerald-950 p-4 text-white"><p className="mb-2 text-xs text-emerald-200">Así le llega a tu cliente</p><div className="ml-auto max-w-[290px] rounded-2xl bg-emerald-800 p-3 text-sm"><div className="mb-2 overflow-hidden rounded-lg bg-emerald-900 p-2"><div className="aspect-video overflow-hidden rounded bg-[var(--surface-muted)]">{products[0]&&photo(products[0])&&<img src={photo(products[0])} alt="" className="size-full object-cover"/>}</div><p className="mt-2 font-bold">{products[0]?.name??'Nombre del producto'} · {formatCurrency(products[0]?.salePrice??0)}</p><p className="text-xs text-emerald-200">{draftConfig.businessName} · rivastock.vercel.app</p></div>{formatCatalogWhatsAppMessage(draft.whatsappMessageTemplate,{product:products[0]?.name??'Producto',price:formatCurrency(products[0]?.salePrice??0),link:getCatalogShareUrl(window.location.origin,config.slug,products[0]?.id),quantity:1})}</div></div><label className="block text-sm font-semibold">Número de WhatsApp<input type="tel" value={draftConfig.whatsappNumber??''} onChange={event=>updateConfig({whatsappNumber:event.target.value})} className="mt-1 min-h-12 w-full rounded-xl border border-[var(--line)] bg-[var(--surface-raised)] px-3"/></label><label className="block text-sm font-semibold">Mensaje al consultar un producto<textarea rows={4} value={draft.whatsappMessageTemplate} onChange={event=>update({whatsappMessageTemplate:event.target.value})} className="mt-1 w-full rounded-xl border border-[var(--line)] bg-[var(--surface-raised)] p-3"/></label><div className="flex flex-wrap gap-2">{[['{producto}','+ producto'],['{precio}','+ precio'],['{link}','+ link'],['{cantidad}','+ cantidad']].map(([value,label])=><button key={value} type="button" onClick={()=>update({whatsappMessageTemplate:`${draft.whatsappMessageTemplate} ${value}`})} className="min-h-10 rounded-full border border-[var(--line)] px-3 text-sm">{label}</button>)}</div>{([['allowOrders','Pedidos online'],['whatsapp','Botón de WhatsApp en cada producto']] as const).map(([key,label])=><label key={key} className="flex min-h-[60px] items-center gap-3 border-b border-[var(--line)] text-sm font-semibold"><input type="checkbox" checked={key==='allowOrders'?draftConfig.allowOrders:draft.showWhatsAppButton} onChange={event=>key==='allowOrders'?updateConfig({allowOrders:event.target.checked}):update({showWhatsAppButton:event.target.checked})} className="size-5 accent-[var(--brand)]"/>{label}</label>)}</div>}
        {section==='whatsapp'&&<section aria-label="Mensaje para consultar por el catálogo" className="space-y-3 rounded-2xl border border-[var(--line)] bg-[var(--surface-raised)] p-4"><label className="block text-sm font-semibold">Mensaje al consultar el catálogo<textarea aria-label="Mensaje al consultar el catálogo" rows={3} value={draft.whatsappCatalogMessageTemplate} onChange={event=>update({whatsappCatalogMessageTemplate:event.target.value})} className="mt-1 w-full rounded-xl border border-[var(--line)] bg-[var(--surface-raised)] p-3 font-normal"/></label><div className="flex flex-wrap gap-2">{[['{negocio}','+ nombre del negocio'],['{link}','+ link del catálogo']].map(([value,label])=><button key={value} type="button" onClick={()=>update({whatsappCatalogMessageTemplate:`${draft.whatsappCatalogMessageTemplate} ${value}`})} className="min-h-10 rounded-full border border-[var(--line)] px-3 text-sm">{label}</button>)}</div><div aria-label="Vista previa del mensaje de WhatsApp" className="rounded-xl bg-emerald-950 p-3 text-sm text-white"><p className="mb-1 text-xs font-semibold text-emerald-200">Vista previa del mensaje</p><p className="whitespace-pre-wrap">{formatCatalogWhatsAppMessage(draft.whatsappCatalogMessageTemplate,{product:'',price:'',businessName:draftConfig.businessName||'Tu negocio',link:getCatalogShareUrl(window.location.origin,draftConfig.slug)})}</p></div></section>}
        {section==='whatsapp'&&<section aria-label="Mensaje de pedido de Súper ofertas" className="space-y-3 rounded-2xl border border-[var(--line)] bg-[var(--surface-raised)] p-4"><label className="block text-sm font-semibold">Mensaje al recibir un pedido en Súper ofertas<textarea aria-label="Mensaje de pedido de Súper ofertas" rows={7} value={draft.whatsappSuperOfferOrderMessageTemplate} onChange={event=>update({whatsappSuperOfferOrderMessageTemplate:event.target.value})} className="mt-1 w-full rounded-xl border border-[var(--line)] bg-[var(--surface-raised)] p-3 font-normal"/></label><p className="text-xs text-[var(--ink-muted)]">Variables: {'{negocio}'}, {'{codigo}'}, {'{productos}'}, {'{subtotal}'}, {'{envio}'}, {'{total}'} y {'{link}'}.</p></section>}
        {section==='business'&&<div className="space-y-4">{([['businessName','Nombre del negocio'],['tagline','Frase corta'],['aboutText','Acerca del negocio']] as const).map(([key,label])=><label key={key} className="block text-sm font-semibold">{label}{key==='aboutText'?<textarea value={draftConfig[key]??''} onChange={event=>updateConfig({[key]:event.target.value})} className="mt-1 min-h-28 w-full rounded-xl border border-[var(--line)] bg-[var(--surface-raised)] p-3"/>:<input value={draftConfig[key]??''} onChange={event=>updateConfig({[key]:event.target.value})} className="mt-1 min-h-12 w-full rounded-xl border border-[var(--line)] bg-[var(--surface-raised)] px-3"/>}</label>)}<div className="space-y-2 rounded-xl border border-[var(--line)] p-3"><label className="block text-sm font-semibold">Tu link<div className="mt-1 flex min-h-12 items-center overflow-hidden rounded-xl border border-[var(--line)] bg-[var(--surface-raised)]"><span className="shrink-0 border-r border-[var(--line)] px-2 text-xs text-[var(--ink-muted)] sm:px-3">rivastock.vercel.app/p/</span><input aria-label="Tu link" type="text" maxLength={40} autoComplete="off" value={draftConfig.slug} onChange={event=>{updateConfig({slug:normalizeCatalogSlug(event.target.value)});setSlugTouched(true);}} className="min-w-0 flex-1 bg-transparent px-2 py-2 text-sm outline-none sm:px-3"/></div></label>{slugTouched&&slugChanged&&slugValidationError&&<p role="alert" className="text-sm text-rose-700 dark:text-rose-300">{slugValidationError}</p>}{slugAvailability?.slug===draftConfig.slug&&!slugValidationError&&<p role={slugAvailability.state==='taken'||slugAvailability.state==='error'?'alert':'status'} className="text-sm text-[var(--ink-muted)]">{slugAvailability.state==='checking'?'Verificando disponibilidad…':slugAvailability.state==='available'?'Link disponible':slugAvailability.state==='taken'?'Ese link ya está en uso.': 'No se pudo verificar la disponibilidad.'}</p>}{slugAvailability?.slug===draftConfig.slug&&slugAvailability.state==='taken'&&slugAvailability.suggestion&&<button type="button" onClick={()=>{updateConfig({slug:slugAvailability.suggestion!});setSlugTouched(true);setError('');}} className="min-h-10 rounded-lg border border-[var(--line)] px-3 text-sm font-semibold">Usar {slugAvailability.suggestion}</button>}{normalizeCatalogSlug(draftConfig.businessName||'')!==draftConfig.slug&&<p className="text-xs text-[var(--ink-muted)]">El nombre sugiere “{normalizeCatalogSlug(draftConfig.businessName||'')}”. Cambiar el nombre no modifica el link ni rompe los links anteriores.</p>}<button type="button" onClick={async()=>{try{const suggestion=await suggestCatalogSlug(draftConfig.businessName||'',config.slug);updateConfig({slug:suggestion});setSlugTouched(true);setError('');}catch(reason){setError(reason instanceof Error?reason.message:'No se pudo sugerir un link disponible.');}}} className="min-h-10 rounded-lg border border-[var(--line)] px-3 text-sm font-semibold">Usar el nombre del negocio</button></div><div className="flex items-center gap-3"><span className="grid size-16 shrink-0 place-items-center overflow-hidden rounded-2xl border border-[var(--line)] bg-[var(--surface-muted)]">{draftConfig.logoUrl?<img src={draftConfig.logoUrl} alt="Logo del negocio" className="size-full object-cover"/>:<ImagePlus size={22}/>}</span><label className="flex min-h-12 flex-1 cursor-pointer items-center justify-center rounded-xl border border-dashed border-[var(--line)] px-3 text-sm font-semibold">{draftConfig.logoUrl?'Cambiar logo':'Subir logo'}<input type="file" accept="image/jpeg,image/png,image/webp,image/svg+xml" disabled={!canEdit} className="sr-only" onChange={async event=>{const file=event.target.files?.[0];if(!file)return;try{updateConfig({logoUrl:await onUploadLogo(file)});}catch(reason){setError(reason instanceof Error?reason.message:'No se pudo subir el logo.');}finally{event.target.value='';}}}/></label></div>{([['instagramUrl','Instagram'],['facebookUrl','Facebook']] as const).map(([key,label])=><label key={key} className="block text-sm font-semibold">{label}<input type="url" value={draftConfig[key]??''} placeholder="https://" onChange={event=>updateConfig({[key]:event.target.value})} className="mt-1 min-h-12 w-full rounded-xl border border-[var(--line)] bg-[var(--surface-raised)] px-3"/></label>)}<label className="block text-sm font-semibold">Email de contacto del catálogo<input type="email" value={draftConfig.contactEmail??''} placeholder="hola@minegocio.com" onChange={event=>updateConfig({contactEmail:event.target.value})} className="mt-1 min-h-12 w-full rounded-xl border border-[var(--line)] bg-[var(--surface-raised)] px-3"/></label><p className="text-xs text-[var(--ink-muted)]">El nombre, logo, enlace, descripción, redes y este email aparecen en el catálogo. El teléfono y email de Información del negocio se muestran en presupuestos.</p></div>}
        {section==='share'&&<div className="space-y-5">
          <div><h3 className="text-lg font-semibold">Vista previa de la tarjeta</h3><p className="mt-1 text-sm text-[var(--ink-muted)]">Así se verá el enlace cuando lo compartas. La imagen no incluye precios.</p></div>
          <div className="mx-auto w-full max-w-xl overflow-hidden rounded-2xl border border-[var(--line)] bg-[var(--surface-raised)] shadow-sm">
            {shareImage ? <img src={shareImage} alt="Imagen de la tarjeta para compartir" className="aspect-[1200/630] w-full object-cover"/> : <div className="grid aspect-[1200/630] place-items-center bg-[var(--surface-2)] text-sm text-[var(--ink-muted)]">Creá una imagen con fotos del catálogo o subí una.</div>}
            <div className="space-y-1 p-4"><p className="line-clamp-1 font-semibold">{shareTitle}</p><p className="line-clamp-2 text-sm text-[var(--ink-muted)]">{shareDescription}</p><p className="truncate text-xs text-[var(--ink-muted)]">{new URL(publicUrl).host}</p></div>
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            <button type="button" onClick={() => void createShareImage()} disabled={shareImageBusy || !canEdit || products.filter(product => photo(product)).length < 2} className="inline-flex min-h-12 items-center justify-center gap-2 rounded-xl bg-[var(--action-bg)] px-4 text-sm font-semibold text-[var(--action-ink)] disabled:cursor-not-allowed disabled:opacity-50"><Sparkles size={17}/>{shareImageBusy ? 'Preparando imagen…' : 'Crear con fotos del catálogo'}</button>
            <label className="inline-flex min-h-12 cursor-pointer items-center justify-center gap-2 rounded-xl border border-[var(--line)] px-4 text-sm font-semibold"><ImagePlus size={17}/>{shareImageBusy ? 'Subiendo…' : 'Cambiar imagen'}<input type="file" accept="image/jpeg,image/png,image/webp" disabled={!canEdit || shareImageBusy} className="sr-only" onChange={event => {const file=event.target.files?.[0];if(file)void uploadShareImage(file);event.target.value='';}}/></label>
          </div>
          {products.filter(product => photo(product)).length < 2 && <p className="text-sm text-[var(--ink-muted)]">Para crear una composición automática necesitás dos productos con foto. También podés cargar una imagen propia.</p>}
          <label className="block text-sm font-semibold">Título<input aria-label="Título de la tarjeta para compartir" maxLength={120} value={draft.shareCard?.title ?? `${draftConfig.businessName || 'Tu negocio'} | Catálogo online`} onChange={event => updateShareCard({ title: event.target.value })} className="mt-1 min-h-12 w-full rounded-xl border border-[var(--line)] bg-[var(--surface-raised)] px-3 font-normal"/></label>
          <label className="block text-sm font-semibold">Descripción<textarea aria-label="Descripción de la tarjeta para compartir" maxLength={240} rows={3} value={draft.shareCard?.description ?? DEFAULT_SHARE_DESCRIPTION} onChange={event => updateShareCard({ description: event.target.value })} className="mt-1 w-full rounded-xl border border-[var(--line)] bg-[var(--surface-raised)] p-3 font-normal"/></label>
          <div className="flex flex-col gap-2 sm:flex-row"><button type="button" onClick={() => void copyShareLink()} aria-label={shareCopied ? 'Enlace copiado' : 'Copiar enlace'} className={`inline-flex min-h-12 flex-1 items-center justify-center gap-2 rounded-xl border px-4 text-sm font-semibold transition-colors duration-200 ${shareCopied ? 'border-[var(--success-line)] bg-[var(--success-surface)] text-[var(--success-ink)]' : 'border-[var(--line)]'}`}><span aria-live="polite" className="inline-flex items-center gap-2">{shareCopied ? <Check key={copyFeedbackKey} size={17} className="catalog-copy-check"/> : <Copy size={17} />}{shareCopied ? '¡Enlace copiado!' : 'Copiar enlace'}</span></button><a href={publicUrl} target="_blank" rel="noreferrer" className="inline-flex min-h-12 flex-1 items-center justify-center gap-2 rounded-xl border border-[var(--line)] px-4 text-sm font-semibold"><ExternalLink size={17}/>Abrir catálogo publicado</a></div>
          <p className="text-xs text-[var(--ink-muted)]">Guardá los cambios para actualizar los metadatos del enlace. WhatsApp puede conservar vistas previas que ya se compartieron.</p>
        </div>}
      </div>
      <CatalogLivePreview config={draftConfig} presentation={draft} categories={categories} products={products} fullScreenOpen={previewOpen} onFullScreenOpenChange={setPreviewOpen}/>
    </div>}
    {coverImageOpen && savedCoverImage && <div role="dialog" aria-modal="true" aria-label="Foto de portada guardada" className="fixed inset-0 z-[90] flex items-center justify-center bg-black/80 p-4" onClick={() => setCoverImageOpen(false)}><div className="relative max-h-full max-w-5xl" onClick={event => event.stopPropagation()}><button type="button" onClick={() => setCoverImageOpen(false)} aria-label="Cerrar foto de portada" className="absolute right-2 top-2 grid size-11 place-items-center rounded-full bg-black/70 text-white"><X size={18}/></button><img src={savedCoverImage} alt="Foto de portada del catálogo" className="max-h-[85dvh] max-w-full rounded-xl object-contain"/></div></div>}
    {error&&<p role="alert" className="mt-5 rounded-lg border border-[var(--danger-ink)] px-3 py-2 text-sm text-[var(--danger-ink)]">{error}</p>}
    {saved&&<p role="status" className="mt-5 flex items-center gap-2 text-sm font-semibold text-[var(--brand-strong)]"><Check size={18}/>Cambios guardados.</p>}
    {dirty&&<div className="pointer-events-none sticky bottom-[calc(5.5rem+env(safe-area-inset-bottom))] z-20 mt-5 flex justify-end px-1 xl:bottom-4">
      <div className="pointer-events-auto w-full max-w-lg rounded-xl border border-[var(--line)] bg-[var(--surface)] p-2 shadow-md xl:w-auto">
        <button type="button" onClick={()=>void save()} disabled={saving||heroVideoBusy||!canEdit} className="min-h-12 w-full rounded-lg bg-[var(--action-bg)] px-5 text-base font-semibold text-[var(--action-ink)] disabled:cursor-not-allowed disabled:opacity-45 xl:min-w-52">{heroVideoBusy?'Subiendo video…':saving?'Guardando…':'Guardar cambios'}</button>
      </div>
    </div>}
  </section>;
}
