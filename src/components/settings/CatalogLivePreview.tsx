import { useEffect, useMemo, useState } from 'react';
import { X, Maximize2, Monitor, Search, Smartphone } from 'lucide-react';
import type { CatalogConfig, Category, Product } from '../../types';
import type { CatalogPresentation } from '../../lib/catalogPresentation';
import { getAllCategoryPhotoUrls, getCategoryPhotoUrls } from '../../lib/catalogCategoryPhotos';
import { CATALOG_SECTION_LABELS, getCatalogHeroVideoOpacity, getCatalogOfferPrice, getActiveCatalogTheme, CATALOG_THEME_OPTIONS, isSecureCatalogMediaUrl, normalizeCatalogSections } from '../../lib/catalogPresentation';
import CatalogChristmasDecorations from '../catalog/CatalogChristmasDecorations';
import CatalogSantaFlyby from '../catalog/CatalogSantaFlyby';
import CatalogAnnouncement from '../catalog/CatalogAnnouncement';
import { formatCurrency, roundPrice } from '../../lib/utils';

interface Props {
  config: CatalogConfig;
  presentation: CatalogPresentation;
  categories: Category[];
  products: Product[];
  fullScreenOpen: boolean;
  onFullScreenOpenChange: (open: boolean) => void;
}

export default function CatalogLivePreview({ config, presentation, categories, products, fullScreenOpen, onFullScreenOpenChange }: Props) {
  const [device, setDevice] = useState<'desktop' | 'mobile'>(() => typeof window !== 'undefined' && window.innerWidth >= 1280 ? 'desktop' : 'mobile');
  const [search, setSearch] = useState('');
  const [activeCategory, setActiveCategory] = useState('all');
  const activeTheme = getActiveCatalogTheme(presentation);
  const theme = CATALOG_THEME_OPTIONS.find(item => item.id === activeTheme);
  const cover = presentation.useBusinessCover ? presentation.heroImageUrl || config.bannerUrl : '';
  const heroVideo = presentation.heroVideo?.url?.trim() && isSecureCatalogMediaUrl(presentation.heroVideo.url) ? presentation.heroVideo : null;
  const heroVideoPoster = heroVideo?.posterUrl && isSecureCatalogMediaUrl(heroVideo.posterUrl) ? heroVideo.posterUrl : '';
  const heroPreviewImage = heroVideo ? heroVideoPoster || cover : cover;
  const heroOverlayOpacity = getCatalogHeroVideoOpacity(presentation.heroVideo?.overlayOpacity) / 100;
  const catalogProducts = useMemo(() => products.filter(product => product.showInCatalog
    && (config.showOutOfStock || product.stock > 0 || product.catalogOnly)), [config.showOutOfStock, products]);
  const categoryRows = [
    { id: 'all', name: 'Todos', photos: getAllCategoryPhotoUrls(catalogProducts, 4, config.categoryPhotoOverrides?.all, config.categoryPhotosEnabled !== false) },
    ...categories.map(category => ({
      id: category.id,
      name: category.name,
      photos: getCategoryPhotoUrls(category.id, catalogProducts, config.categoryPhotoOverrides?.[category.id], config.categoryPhotosEnabled !== false),
    })),
  ];
  const normalizedSearch = search.trim().toLocaleLowerCase('es-AR');
  const searchableProducts = useMemo(() => catalogProducts.filter(product => product.name.toLocaleLowerCase('es-AR').includes(normalizedSearch)), [catalogProducts, normalizedSearch]);
  const visibleProducts = useMemo(() => searchableProducts.filter(product => activeCategory === 'all' || product.categoryId === activeCategory), [activeCategory, searchableProducts]);
  const sections = normalizeCatalogSections(presentation.sections).filter(section => section.visible);
  const featuredProducts = searchableProducts.filter(product => presentation.featuredProductIds.includes(product.id)
    || Boolean(presentation.featuredCategoryId && product.categoryId === presentation.featuredCategoryId));
  const offerEndTime = presentation.offerEndsAt ? Date.parse(presentation.offerEndsAt) : Number.NaN;
  const offersAreActive = Number.isFinite(offerEndTime) && offerEndTime > Date.now();
  const offerProducts = searchableProducts.filter(product => offersAreActive
    && presentation.offerProductIds.includes(product.id)
    && getCatalogOfferPrice(product.salePrice, presentation.offerDiscountPercentByProduct[product.id] ?? 0) !== null);
  const newProducts = searchableProducts.filter(product => {
    const createdAt = Date.parse(product.createdAt);
    return Number.isFinite(createdAt) && createdAt >= Date.now() - 30 * 24 * 60 * 60 * 1000;
  });

  useEffect(() => {
    if (!fullScreenOpen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === 'Escape') onFullScreenOpenChange(false); };
    window.addEventListener('keydown', closeOnEscape);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', closeOnEscape);
    };
  }, [fullScreenOpen, onFullScreenOpenChange]);

  const preview = (compact: boolean) => <div className="min-h-full bg-[#fbfaf7] text-[#25262b]">
    <div className="border-b border-[#e8e4dc] px-4 py-3">
      <div className="flex items-center gap-2">
        {config.logoUrl && <img src={config.logoUrl} alt="" className="size-8 rounded-lg object-cover"/>}
        <strong className="min-w-0 flex-1 truncate text-sm">{config.businessName || 'Tu negocio'}</strong>
        <button type="button" aria-label="Buscar productos (vista previa)" className="grid size-9 place-items-center rounded-full border border-[#e8e4dc] text-xs"><Search size={15}/></button>
      </div>
    </div>
    <CatalogAnnouncement
      text={presentation.ambience.announcementText}
      backgroundColor={config.announcementColor || presentation.accentColor}
      textColor="#ffffff"
      christmas={activeTheme === 'christmas' && presentation.ambience.headerDecoration}
      animated={presentation.ambience.animatedEffects}
    />
    <header className={`relative flex flex-col justify-end overflow-hidden bg-cover bg-center p-5 text-white ${compact ? 'h-44' : 'h-56'}`} style={{ backgroundColor: presentation.heroColor, backgroundImage: heroPreviewImage ? `linear-gradient(90deg,rgba(0,0,0,${heroVideo ? heroOverlayOpacity : .62}),rgba(0,0,0,.12)),url(${heroPreviewImage})` : heroVideo ? `linear-gradient(rgba(0,0,0,${heroOverlayOpacity}),rgba(0,0,0,${heroOverlayOpacity}))` : undefined }}>
      {activeTheme === 'christmas' && presentation.ambience.headerDecoration && <CatalogChristmasDecorations animated={presentation.ambience.animatedEffects} showSnow showLights={false}/>}
      {activeTheme === 'christmas' && presentation.ambience.headerDecoration && <CatalogSantaFlyby animated={false} preview/>}
      {heroVideo && <span className="absolute bottom-2 right-2 rounded-full bg-black/65 px-2 py-1 text-[10px] font-semibold text-white">Video de fondo · vista previa con imagen fija</span>}
      <div className="relative z-[3]">
        <p className="text-xs font-semibold uppercase tracking-wide text-white/80">{theme?.label || 'Catálogo'}</p>
        <h2 className="mt-1 text-2xl font-black leading-tight">{presentation.heroTitle || config.businessName || 'Tu catálogo'}</h2>
        <p className="mt-1 line-clamp-2 text-sm text-white/85">{presentation.heroDescription || config.welcomeMessage}</p>
      </div>
    </header>
    {(featuredProducts.length > 0 || offerProducts.length > 0) && <div className="grid gap-2 px-4 pt-4 sm:grid-cols-2">
      {featuredProducts.length > 0 && <div className="rounded-xl bg-[#e8eaf2] p-3 text-[#28334d]"><p className="text-xs font-bold uppercase tracking-wide">Selección de temporada</p><p className="mt-1 text-sm font-black">Elegidos para vos</p><p className="text-xs">{featuredProducts.length} destacados</p></div>}
      {offerProducts.length > 0 && <div className="rounded-xl bg-[#f6e8e7] p-3 text-[#693634]"><p className="text-xs font-bold uppercase tracking-wide">Por tiempo limitado</p><p className="mt-1 text-sm font-black">Ofertas relámpago</p><p className="text-xs">Hasta {Math.max(...offerProducts.map(product => presentation.offerDiscountPercentByProduct[product.id] ?? 0))}% de descuento</p></div>}
    </div>}
    <div className="space-y-3 bg-[#fbfaf7] px-4 py-3">
      <label className="flex min-h-10 items-center gap-2 rounded-xl border border-[#e8e4dc] bg-white px-3 text-xs text-[#77766f]"><Search size={14}/><input aria-label="Buscar productos en la vista previa" value={search} onChange={event => setSearch(event.target.value)} placeholder="Buscar productos…" className="min-w-0 flex-1 bg-transparent py-2 outline-none"/></label>
    </div>
    <main className="space-y-5 px-4 pb-6">
      {sections.map(section => {
        if (section.id === 'categories') return <section key={section.id} aria-label={CATALOG_SECTION_LABELS.categories}>
          <h3 className="mb-2 text-sm font-bold">{CATALOG_SECTION_LABELS.categories}</h3>
          <nav aria-label="Categorías de vista previa" className="flex gap-3 overflow-x-auto pb-2">
            {categoryRows.map(category => <button key={category.id} type="button" aria-pressed={activeCategory === category.id} onClick={() => setActiveCategory(category.id)} className="flex w-16 shrink-0 flex-col items-center gap-1 text-center text-xs font-semibold aria-pressed:text-indigo-700">
          <span className="grid size-12 place-items-center overflow-hidden rounded-full bg-[#eeece6] text-xs text-[#77766f]">
            {category.photos.length > 0 ? <img src={category.photos[0]} alt="" className="size-full object-cover"/> : category.name.slice(0, 1)}
          </span>{category.name}
            </button>)}
          </nav>
        </section>;

        const sectionProducts = section.id === 'featured' ? featuredProducts
          : section.id === 'offers' ? offerProducts
            : section.id === 'new' ? newProducts : visibleProducts;
        if (!sectionProducts.length) return null;
        return <section key={section.id} aria-label={CATALOG_SECTION_LABELS[section.id]} className="space-y-3">
          <div className="flex items-center justify-between"><h3 className="font-bold">{CATALOG_SECTION_LABELS[section.id]}</h3><span className="text-xs text-[#77766f]">{sectionProducts.length} productos</span></div>
          <div className="grid grid-cols-2 gap-3">
        {sectionProducts.slice(0, compact ? 4 : 8).map(product => {
          const image = product.images?.[0] || product.imageUrl;
          const offerDiscount = section.id === 'offers' ? presentation.offerDiscountPercentByProduct[product.id] ?? 0 : 0;
          const offerPrice = offersAreActive && presentation.offerProductIds.includes(product.id)
            ? getCatalogOfferPrice(product.salePrice, offerDiscount) : null;
          const price = offerPrice
            ? offerPrice
            : roundPrice(product.salePrice);
          return <article key={product.id} className="flex flex-col overflow-hidden rounded-xl border border-[#e8e4dc] bg-white">
            {activeTheme === 'christmas' && presentation.ambience.productDecoration && <CatalogChristmasDecorations animated={presentation.ambience.animatedEffects} variant="card"/>}
            <div className="catalog-product-image relative aspect-square overflow-hidden bg-[#f0eee8]">{image && <img src={image} alt="" className="size-full object-cover"/>}</div>
            <div className="p-2"><p className="line-clamp-2 min-h-8 text-xs font-semibold">{product.name}</p>{config.showPrices && <p className="mt-1 text-sm font-black" style={{ color: presentation.accentColor }}>{formatCurrency(price)}</p>}{config.showStock && <p className="text-xs text-[#77766f]">{product.stock > 0 ? 'Disponible' : 'Por pedido'}</p>}</div>
          </article>;
        })}
          </div>
        </section>;
      })}
      {config.whatsappNumber && presentation.showWhatsAppButton && <div className="flex min-h-11 items-center justify-center gap-2 rounded-full bg-emerald-600 text-sm font-bold text-white"><span aria-hidden="true">●</span>WhatsApp</div>}
      {!sections.some(section => section.id === 'categories' || (section.id === 'all' ? visibleProducts.length : section.id === 'featured' ? featuredProducts.length : section.id === 'offers' ? offerProducts.length : newProducts.length)) && <p className="rounded-xl border border-dashed border-[#d8d4ca] px-3 py-6 text-center text-xs text-[#77766f]">Los productos y secciones publicados van a aparecer acá.</p>}
    </main>
    <footer className="space-y-2 border-t border-[#e8e4dc] px-4 py-5 text-xs text-[#77766f]">
      <strong className="block text-sm text-[#25262b]">{config.businessName || 'Tu negocio'}</strong>
      {config.tagline && <p>{config.tagline}</p>}
      {config.aboutText && <p className="line-clamp-3">{config.aboutText}</p>}
      {config.contactEmail && <p>{config.contactEmail}</p>}
      <div className="flex gap-3">{config.instagramUrl && <span>Instagram</span>}{config.facebookUrl && <span>Facebook</span>}{config.whatsappNumber && <span>WhatsApp</span>}</div>
    </footer>
  </div>;

  const previewSurface = <div className={`overflow-y-auto rounded-xl border border-[var(--line)] bg-[#fbfaf7] shadow-sm ${device === 'mobile' ? 'mx-auto h-[min(72dvh,620px)] w-full max-w-[390px]' : 'h-[min(72dvh,620px)] w-full'}`}>
    {preview(device === 'mobile')}
  </div>;

  return <>
    <section aria-label="Vista previa en vivo del catálogo" aria-description="Vista previa completa e interactiva del catálogo en escritorio o celular" className="hidden min-w-0 space-y-3 xl:sticky xl:top-4 xl:block">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="mr-auto font-semibold text-[var(--ink)]">Vista previa</h3>
        <button type="button" aria-pressed={device === 'desktop'} onClick={() => setDevice('desktop')} className={`flex min-h-11 items-center gap-2 rounded-lg border px-3 text-sm font-semibold ${device === 'desktop' ? 'border-[var(--brand)] bg-[var(--brand-soft)] text-[var(--brand-strong)]' : 'border-[var(--line)]'}`}><Monitor size={16}/>Escritorio</button>
        <button type="button" aria-pressed={device === 'mobile'} onClick={() => setDevice('mobile')} className={`flex min-h-11 items-center gap-2 rounded-lg border px-3 text-sm font-semibold ${device === 'mobile' ? 'border-[var(--brand)] bg-[var(--brand-soft)] text-[var(--brand-strong)]' : 'border-[var(--line)]'}`}><Smartphone size={16}/>Celular</button>
        <button type="button" onClick={() => onFullScreenOpenChange(true)} className="grid size-11 place-items-center rounded-lg border border-[var(--line)]" aria-label="Abrir vista previa a pantalla completa"><Maximize2 size={16}/></button>
      </div>
      {previewSurface}
    </section>
    {fullScreenOpen && <div role="dialog" aria-modal="true" aria-label="Vista previa del catálogo" className="fixed inset-0 z-[80] flex flex-col bg-[#fbfaf7] px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-[max(0.75rem,env(safe-area-inset-top))] text-slate-900">
      <header className="flex min-h-12 items-center gap-2 border-b border-[#e8e4dc] pb-2">
        <h2 className="min-w-0 flex-1 truncate text-sm font-bold sm:text-base">Vista previa del catálogo</h2>
        <div className="flex shrink-0 gap-1 rounded-lg border border-[#e8e4dc] p-0.5">
          <button type="button" aria-pressed={device === 'desktop'} onClick={() => setDevice('desktop')} className={`flex min-h-11 items-center gap-1 rounded-md px-2 text-xs font-semibold ${device === 'desktop' ? 'bg-[#e8eaf2] text-[#28334d]' : ''}`}><Monitor size={15}/><span>Escritorio</span></button>
          <button type="button" aria-pressed={device === 'mobile'} onClick={() => setDevice('mobile')} className={`flex min-h-11 items-center gap-1 rounded-md px-2 text-xs font-semibold ${device === 'mobile' ? 'bg-[#e8eaf2] text-[#28334d]' : ''}`}><Smartphone size={15}/><span>Celular</span></button>
        </div>
        <button type="button" onClick={() => onFullScreenOpenChange(false)} className="grid size-11 shrink-0 place-items-center rounded-xl border border-[#e8e4dc]" aria-label="Cerrar vista previa"><X size={18}/></button>
      </header>
      <div className="min-h-0 flex-1 overflow-auto pt-3">
        <div className={`mx-auto min-h-full overflow-hidden rounded-xl border border-[#e8e4dc] ${device === 'mobile' ? 'max-w-[430px]' : 'min-w-[760px] max-w-[1100px]'}`}>{preview(device === 'mobile')}</div>
      </div>
    </div>}
  </>;
}
