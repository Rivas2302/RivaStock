(() => {
  const MAX_PRODUCTS = 5_000;
  const MAX_NAME_LENGTH = 200;
  const MAX_TEXT_LENGTH = 1_000;
  const PRICE_RE = /(?:ARS|USD|U\$S|US\$|\$|€|£)?\s*\d[\d.,\s]*/i;
  const PRODUCT_NAMES = ['name', 'nombre', 'title', 'titulo', 'description', 'descripcion', 'product_name'];
  const PRICE_NAMES = ['price', 'precio', 'amount', 'importe', 'valor', 'current_price', 'sale_price', 'precio_actual'];
  const IMAGE_NAMES = ['image', 'imagen', 'images', 'imagenes', 'photo', 'foto', 'thumbnail', 'picture', 'featured_image'];
  const BRAND_NAMES = ['brand', 'marca', 'manufacturer', 'fabricante'];
  const CODE_NAMES = ['sku', 'code', 'codigo', 'product_code', 'barcode', 'id', 'permalink'];
  const CATEGORY_NAMES = ['category', 'categoria', 'rubro', 'product_category'];
  const UNSAFE_DOM = 'form,button,input,select,textarea,[contenteditable="true"],.list_description,.video_centrado,.carousel-control,.swiper-button-next,.swiper-button-prev,[aria-label*="slide" i]';
  const LIST_PRICE_SELECTORS = 'del,.old,[class~="old"],.price-original,[class*="original"],[class*="regular"],[data-list-price],[class*="old-price"],[class*="price-old"]';
  const PRICE_TEXT = /(?:\bARS\b|\bUSD\b|U\$S|US\$|ARG\s*\$|AR\$|[$€£])\s*\d/i;

  function decodeHtmlEntities(value) {
    const named = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ', ndash: '–', mdash: '—', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“' };
    return String(value ?? '').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (entity, token) => {
      if (token[0] === '#') {
        const radix = token[1]?.toLowerCase() === 'x' ? 16 : 10;
        const digits = radix === 16 ? token.slice(2) : token.slice(1);
        const point = Number.parseInt(digits, radix);
        return Number.isFinite(point) && point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : entity;
      }
      return named[token.toLowerCase()] ?? entity;
    });
  }

  function normalizeName(value) {
    let name = decodeHtmlEntities(value).replace(/\s+/g, ' ').replace(/[_\s]+$/g, '').trim();
    const notes = [];
    const noteMatch = name.match(/^\((sin\s+cambio|sin\s+devoluci[oó]n)\)\s*/i);
    if (noteMatch) {
      notes.push(noteMatch[1].replace(/\s+/g, ' ').toLocaleLowerCase('es-AR').replace(/(^|\s)\p{L}/gu, match => match.toLocaleUpperCase('es-AR')));
      name = name.slice(noteMatch[0].length);
    }
    let altCode = null;
    const parenthetical = name.match(/^\(([A-Z0-9._/-]+)\)\s*[–—-]?\s*/i);
    if (parenthetical && !/\s/.test(parenthetical[1])) {
      altCode = parenthetical[1];
      name = name.slice(parenthetical[0].length);
    } else {
      const separatedCode = name.match(/^([A-Z0-9][A-Z0-9._/-]{1,})\s+[–—-]\s+/i);
      if (separatedCode && /\d/.test(separatedCode[1])) {
        altCode = separatedCode[1];
        name = name.slice(separatedCode[0].length);
      } else {
        const numericPrefix = name.match(/^(\d{4,})\s+(?=[\p{L}])/u);
        if (numericPrefix) {
          altCode = numericPrefix[1];
          name = name.slice(numericPrefix[0].length);
        }
      }
    }
    name = name.replace(/[_\s]+$/g, '').replace(/\s+/g, ' ').trim();
    if (name && !/[a-záéíóúñü]/.test(name)) {
      name = name.toLocaleLowerCase('es-AR').replace(/(^|[\s/(-])([\p{L}])/gu, (_, lead, letter) => `${lead}${letter.toLocaleUpperCase('es-AR')}`);
    }
    return { name: name.slice(0, MAX_NAME_LENGTH), altCode, notes };
  }

  function normalizeCurrency(value, pageUrl = '') {
    const currency = String(value ?? '').toUpperCase();
    if (/\bUSD\b|U\$S|US\$/.test(currency)) return 'USD';
    if (/\bARS\b|\$/.test(currency)) return 'ARS';
    if (/€/.test(currency)) return 'EUR';
    if (/£/.test(currency)) return 'GBP';
    try { if (/\.com\.ar$|\.ar$/.test(new URL(pageUrl).hostname)) return 'ARS'; } catch { /* A relative or missing source URL is common in fixtures. */ }
    return 'ARS';
  }

  function parsePrice(value, options = {}) {
    if (value === null || value === undefined || value === '') return { price: null, currency: normalizeCurrency(options.currency, options.pageUrl), needsReview: true };
    const minorUnit = Number.isInteger(options.minorUnit) && options.minorUnit >= 0 && options.minorUnit <= 4 ? options.minorUnit : null;
    if (typeof value === 'number' || (typeof value === 'string' && /^\s*\d+\s*$/.test(value) && minorUnit !== null)) {
      const numeric = Number(value);
      const amount = minorUnit !== null && Number.isInteger(numeric) ? numeric / (10 ** minorUnit) : numeric;
      return finishPrice(amount, options.currency, options.pageUrl);
    }
    if (typeof value === 'object') {
      const amount = value.amount ?? value.value ?? value.price ?? value.precio;
      return parsePrice(amount, { ...options, currency: value.currency ?? value.currency_code ?? options.currency, minorUnit: value.minor_unit ?? value.currency_minor_unit ?? options.minorUnit });
    }
    let text = decodeHtmlEntities(String(value)).replace(/\u00a0/g, ' ').trim();
    if (!/\d/.test(text) || /consultar|sin\s+precio|a\s+convenir/i.test(text)) return { price: null, currency: normalizeCurrency(text || options.currency, options.pageUrl), needsReview: true };
    const currency = normalizeCurrency(text || options.currency, options.pageUrl);
    text = text.replace(/[^\d.,]/g, '');
    if (!text) return { price: null, currency, needsReview: true };
    const lastDot = text.lastIndexOf('.');
    const lastComma = text.lastIndexOf(',');
    const lastSeparator = Math.max(lastDot, lastComma);
    if (lastSeparator >= 0) {
      const trailingDigits = text.slice(lastSeparator + 1).replace(/\D/g, '').length;
      if (trailingDigits === 2) {
        const integer = text.slice(0, lastSeparator).replace(/[.,]/g, '');
        const decimal = text.slice(lastSeparator + 1).replace(/[.,]/g, '');
        return finishPrice(Number(`${integer || '0'}.${decimal}`), currency, options.pageUrl);
      }
      if (trailingDigits === 3) return finishPrice(Number(text.replace(/[.,]/g, '')), currency, options.pageUrl);
    }
    return finishPrice(Number(text.replace(/[.,]/g, '')), currency, options.pageUrl);
  }

  function parseLabeledPrices(value, options = {}) {
    const text = safeText(value);
    const labeled = [...text.matchAll(/(mayorista|minorista|mayor|minor)\s*:?\s*((?:ARS|USD|U\$S|US\$|\$)?\s*\d[\d.,\s]*)/gi)];
    if (labeled.length < 2) return null;
    const prices = labeled.map(match => ({
      label: /mayor/i.test(match[1]) ? 'mayorista' : 'minorista',
      price: parsePrice(match[2], options).price,
    })).filter(option => option.price !== null);
    if (!prices.length) return null;
    return { wholesale: prices.find(option => option.label === 'mayorista')?.price ?? null, retail: prices.find(option => option.label === 'minorista')?.price ?? null, options: prices };
  }

  function finishPrice(amount, currency, pageUrl) {
    const normalizedCurrency = normalizeCurrency(currency, pageUrl);
    if (!Number.isFinite(amount) || amount <= 0) return { price: null, currency: normalizedCurrency, needsReview: true };
    const rounded = Math.round(amount * 100) / 100;
    return { price: rounded, currency: normalizedCurrency, needsReview: rounded > 5_000_000 };
  }

  function lookup(object, paths) {
    for (const path of paths) {
      let value = object;
      for (const segment of path.split('.')) value = value && typeof value === 'object' ? value[segment] : undefined;
      if (value !== undefined && value !== null && value !== '') return value;
    }
    return null;
  }

  function firstNonEmpty(values) {
    return values.find(value => value !== undefined && value !== null && value !== '') ?? null;
  }

  function imageValues(value) {
    const values = Array.isArray(value) ? value : value == null ? [] : [value];
    return values.flatMap(item => {
      if (typeof item === 'string') return [item];
      if (item && typeof item === 'object') {
        const candidate = firstNonEmpty([item.url, item.src, item.image, item.href, item.contentUrl]);
        return candidate ? [candidate] : [];
      }
      return [];
    }).slice(0, 5);
  }

  function normalizeImage(value, pageUrl = '') {
    if (typeof value !== 'string' || !value.trim()) return null;
    try {
      const url = new URL(value.trim(), pageUrl || undefined);
      if (!['http:', 'https:'].includes(url.protocol)) return null;
      url.protocol = 'https:';
      return url.href;
    } catch { return null; }
  }

  function normalizeCategory(value) {
    let category = decodeHtmlEntities(value).replace(/[＊*]/g, '').replace(/\s+/g, ' ').trim();
    if (category && !/[a-záéíóúñü]/.test(category)) category = category.toLocaleLowerCase('es-AR');
    return category.replace(/(^|\s)\p{L}/gu, match => match.toLocaleUpperCase('es-AR')) || null;
  }

  function getProductRecord(object, pageUrl, evidence = {}) {
    if (!object || typeof object !== 'object' || Array.isArray(object)) return null;
    const titleRaw = firstNonEmpty([lookup(object, PRODUCT_NAMES), lookup(object, ['product.name', 'product.title', 'item.name', 'item.title'])]);
    const priceRaw = firstNonEmpty([
      lookup(object, ['price', 'precio', 'current_price', 'currentPrice', 'sale_price', 'salePrice', 'precio_actual', 'prices.price', 'prices.sale_price', 'offers.price', 'offers.0.price', 'offer.price']),
      lookup(object, ['amount', 'importe', 'valor']),
    ]);
    if (typeof titleRaw !== 'string' || priceRaw === null || priceRaw === undefined || priceRaw === '') return null;
    const priceContainer = firstNonEmpty([object.prices, object.price, object.offers?.[0], object.offer, object]);
    const currencyRaw = firstNonEmpty([
      lookup(object, ['currency_code', 'currency', 'priceCurrency', 'moneda', 'prices.currency_code', 'prices.currency']),
      lookup(priceContainer, ['currency_code', 'currency', 'priceCurrency', 'moneda']),
    ]);
    const minorUnit = firstNonEmpty([
      lookup(object, ['currency_minor_unit', 'minor_unit', 'minorUnit', 'prices.currency_minor_unit']),
      lookup(priceContainer, ['currency_minor_unit', 'minor_unit', 'minorUnit']),
    ]);
    const parsedPrice = parsePrice(priceRaw, { currency: currencyRaw, minorUnit: Number(minorUnit), pageUrl });
    const comparePrice = firstNonEmpty([
      lookup(object, ['regular_price', 'regularPrice', 'compare_at_price', 'compareAtPrice', 'list_price', 'listPrice', 'original_price', 'precio_original', 'price.regular_price', 'prices.regular_price']),
    ]);
    const parsedListPrice = comparePrice ? parsePrice(comparePrice, { currency: currencyRaw, minorUnit: Number(minorUnit), pageUrl }).price : null;
    const normalizedName = normalizeName(titleRaw);
    if (!normalizedName.name) return null;
    let code = firstNonEmpty([lookup(object, CODE_NAMES), lookup(object, ['product.sku', 'product.id'])]);
    if (typeof code === 'object') code = code.value ?? code.id ?? code.code ?? null;
    code = code == null ? normalizedName.altCode : String(code).trim() || normalizedName.altCode;
    const images = imageValues(lookup(object, IMAGE_NAMES)).map(image => normalizeImage(image, pageUrl)).filter(Boolean);
    const category = lookup(object, CATEGORY_NAMES);
    const brandRaw = firstNonEmpty([lookup(object, ['product.brand.name', 'brand.name', 'manufacturer.name']), lookup(object, BRAND_NAMES)]);
    const row = {
      key: '', code: code ? String(code).slice(0, 100) : null, altCode: normalizedName.altCode,
      name: normalizedName.name, price: parsedPrice.price, listPrice: parsedListPrice,
      currency: parsedPrice.currency, category: category ? normalizeCategory(String(category)) : null,
      brand: brandRaw ? safeText(brandRaw) : null,
      imageUrl: images[0] ?? null, images, url: normalizeImage(lookup(object, ['permalink', 'url', 'link', 'product_url']), pageUrl),
      packSize: parsePackSize(firstNonEmpty([lookup(object, ['pack_size', 'packSize', 'quantity_per_pack', 'units_per_pack', 'minimum_quantity', 'min_quantity'])])),
      packPrice: parsePrice(firstNonEmpty([lookup(object, ['pack_price', 'packPrice', 'case_price', 'bulk_price'])]), { currency: currencyRaw, minorUnit: Number(minorUnit), pageUrl }).price,
      packCurrency: normalizeCurrency(firstNonEmpty([lookup(object, ['pack_currency', 'packCurrency', 'case_currency', 'bulk_currency'])]) ?? currencyRaw, pageUrl),
      notes: normalizedName.notes, needsPriceReview: parsedPrice.needsReview, raw: null,
    };
    row.key = buildKey(row);
    if (evidence.priceLabels && /mayorista/i.test(evidence.priceLabels) && /minorista/i.test(evidence.priceLabels)) row.priceLabels = ['mayorista', 'minorista'];
    return row;
  }

  function parsePackSize(value) {
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value;
    const text = String(value ?? '');
    const packMatch = text.match(/(?:bulto|pack|caja|por\s+bulto)\s*(?:de\s*)?(?:x|×|:)?\s*(\d{1,5})|(?:x|×)\s*(\d{1,5})\s*(?:unidades?|u\b)?/i);
    const match = packMatch ?? text.match(/\d+/);
    return match ? Number(match[1] ?? match[0]) : null;
  }

  function extractReportedTotal(value) {
    const text = String(value ?? '').replace(/\s+/g, ' ').slice(0, 50_000);
    const range = text.match(/(?:mostrando\s*)?\d{1,5}\s*(?:-|–|a)\s*\d{1,5}\s*(?:de|of)\s*(\d{1,6})\s*(?:productos?|items?)?/i)
      ?? text.match(/\b(?:productos?|items?)\s*\d{1,5}\s*(?:de|of)\s*(\d{1,6})\b/i);
    const category = text.match(/\b(?:todos?|all)\s*[([]?\s*(\d{1,6})\s*[)\]]?/i);
    const total = Number(range?.[1] ?? range?.[2] ?? category?.[1]);
    return Number.isSafeInteger(total) && total > 0 && total <= MAX_PRODUCTS ? total : null;
  }

  function buildKey(row) {
    return row.code ? `code:${row.code.trim().toLocaleUpperCase('es-AR')}` : `name:${row.name.toLocaleLowerCase('es-AR')}|${row.price ?? 'no-price'}`;
  }

  function extractObjects(value, pageUrl, output, depth = 0) {
    if (!value || depth > 14 || output.length >= MAX_PRODUCTS * 4) return;
    if (Array.isArray(value)) {
      for (const item of value) extractObjects(item, pageUrl, output, depth + 1);
      return;
    }
    if (typeof value !== 'object') return;
    const record = getProductRecord(value, pageUrl);
    if (record) output.push(record);
    for (const [key, child] of Object.entries(value)) {
      if (/token|cookie|session|auth|credential|password|email|user|customer|profile|headers/i.test(key)) continue;
      extractObjects(child, pageUrl, output, depth + 1);
    }
  }

  function collectDomEvidence(document) {
    const candidates = new Set();
    const selectors = [
      '.caja_producto', 'div[data-id]', 'article[data-sku]', '[data-sku]', '[data-product]', '[data-product-id]', '[itemtype*="Product" i]',
      'article.product', 'article.product-card', 'article.card', 'li.product', '.product-card', '.product-item', '.wd-product', '.product-grid-item',
      '.js-item-product', '.item-product', '.grid-item.product', '[class*="product-card"]',
    ];
    for (const selector of selectors) for (const node of document.querySelectorAll(selector)) candidates.add(node);
    const all = [...candidates].filter(node => node && !node.closest(UNSAFE_DOM));
    const cards = [];
    for (const node of all) {
      if (!visible(node)) continue;
      if (node.matches('img,svg,button,input,select,textarea')) continue;
      const title = node.querySelector('.descrip h1, .header, h1, h2, h3, [itemprop="name"], .product-title, .woocommerce-loop-product__title, .js-item-name, [class*="title"], [class*="nombre"], [class*="name"]');
      const priceNodes = [...node.querySelectorAll('[itemprop="price"], p.datos strong, strong.caja_precio_noimptk, .price-current, .sale-price, .woocommerce-Price-amount, .price, [class*="price"], [class*="precio"], [class*="ars"], [class*="usd"], p, span, strong, b')]
        .filter(candidate => !candidate.closest(`${LIST_PRICE_SELECTORS},[class*="bulto"],[class*="pack"],[class*="bulk"],[class*="case"]`)
          && (PRICE_TEXT.test(safeText(candidate.textContent))
            || (candidate.matches('p.datos strong, strong.caja_precio_noimptk') && /^\d+(?:[.,]\d+)*$/.test(safeText(candidate.textContent)))));
      const genericPriceLeaves = [...node.querySelectorAll('*')].filter(candidate => candidate.children.length === 0
        && !candidate.closest(LIST_PRICE_SELECTORS)
        && PRICE_TEXT.test(safeText(candidate.textContent)));
      const priceNode = chooseUnitPriceNode([...priceNodes, ...genericPriceLeaves]);
      const imageNodes = [...node.querySelectorAll('.carousel-inner .item img, img')]
        .filter(image => !image.closest(UNSAFE_DOM) && isLikelyProductImage(image))
        .sort((left, right) => imageArea(right) - imageArea(left));
      if (!title || !priceNode || imageNodes.length === 0) continue;
      const safeTexts = collectSafeText(node);
      const titleText = safeText(title.textContent);
      const codeElement = node.querySelector('[itemprop="sku"], [data-sku], [class*="sku"]');
      const codeElementText = codeElement && !codeElement.closest(UNSAFE_DOM)
        ? (codeElement.getAttribute('content') || codeElement.getAttribute('data-sku') || safeText(codeElement.textContent))
        : '';
      const codeIcon = node.querySelector('i.code.icon');
      let iconCodeText = '';
      if (codeIcon?.parentElement) {
        const siblings = [...codeIcon.parentElement.childNodes];
        const iconIndex = siblings.indexOf(codeIcon);
        iconCodeText = siblings.slice(iconIndex + 1).map(sibling => safeText(sibling.textContent)).join(' ').trim();
      }
      const codeLine = codeElementText || iconCodeText || safeTexts.find(text => /(?:sku|c[oó]d(?:igo)?|codigo)\s*[:#]/i.test(text)) || '';
      const labeledCodeMatch = codeLine.match(/(?:sku|c[oó]d(?:igo)?|codigo)\s*\.?\s*[:#]?\s*([\w./-]+)/i);
      const codeMatch = labeledCodeMatch ?? (codeIcon ? codeLine.match(/^\s*([\w./-]+)\s*$/) : null);
      const productAnchor = node.querySelector('a.woocommerce-LoopProduct-link,a.product-link,a.js-item-name,a.wd-entities-title[href],.wd-entities-title a[href],a.product-card-link[href],[data-detalle-producto-id][href],[itemprop="url"]');
      const classProductId = String(node.className || '').match(/(?:^|\s)post-(\d+)(?:\s|$)/)?.[1];
      let permalinkCode = null;
      try { if (productAnchor?.href) permalinkCode = new URL(productAnchor.href, document.location?.href).pathname.replace(/\/$/, '').slice(0, 100) || null; } catch { /* Ignore invalid product links. */ }
      const fallbackCode = node.getAttribute('data-sku')
        ?? imageNodes.find(image => image.getAttribute('data-codigo'))?.getAttribute('data-codigo')
        ?? node.querySelector('a[name]')?.getAttribute('name')
        ?? node.getAttribute('data-product-id')
        ?? node.getAttribute('data-id')
        ?? node.querySelector('[data-detalle-producto-id]')?.getAttribute('data-detalle-producto-id')
        ?? classProductId
        ?? permalinkCode
        ?? node.getAttribute('data-product');
      const categoryNode = node.querySelector('.meta .category, p.rubro_centrado, [itemprop="category"], [data-category], [class*="category"], [class*="categoria"], [class*="rubro"], [class*="ceja"], [class*="eyebrow"]');
      const previousTitleParagraph = title?.previousElementSibling;
      const fallbackBrandNode = previousTitleParagraph?.tagName === 'P' && !PRICE_TEXT.test(safeText(previousTitleParagraph.textContent))
        ? previousTitleParagraph : null;
      const brandNode = node.querySelector('.meta .brand, [itemprop="brand"], [class*="brand"], [class*="marca"]') ?? fallbackBrandNode;
      const currentPriceNode = priceNode.cloneNode(true);
      currentPriceNode.querySelectorAll(LIST_PRICE_SELECTORS).forEach(listPrice => listPrice.remove());
      const priceText = safeText(currentPriceNode.textContent);
      const imageUrls = imageNodes.flatMap(image => [
        image.currentSrc,
        bestSrcsetCandidate(image.getAttribute('data-srcset')),
        bestSrcsetCandidate(image.getAttribute('srcset')),
        image.getAttribute('data-src'), image.getAttribute('data-lazy'), image.getAttribute('src'), image.src,
      ]).filter(Boolean);
      const allText = safeTexts.join(' ');
      const listPriceNode = node.querySelector(LIST_PRICE_SELECTORS);
      const packPriceNode = node.querySelector('[class*="bulto-precio"],[class*="pack-price"],[class*="bulk-price"],[class*="case-price"]');
      cards.push({
        title: titleText, text: allText.slice(0, MAX_TEXT_LENGTH), priceText,
        code: codeMatch?.[1] ?? fallbackCode ?? null,
        category: categoryNode ? safeText(categoryNode.textContent) : safeTexts.find(text => /^rubro\s*:/i.test(text))?.replace(/^rubro\s*:\s*/i, '') ?? null,
        brand: brandNode ? safeText(brandNode.textContent) : null,
        imageUrls: imageUrls.slice(0, 5), url: productAnchor?.href ?? document.location?.href ?? null,
        packText: safeTexts.find(text => /(?:p\/bulto|por\s+bulto|bulto\s*(?:x|×)|(?:x|×)\s*bulto|pack\s*(?:x|×)|m[ií]nimo)/i.test(text)) ?? null,
        packPriceText: packPriceNode ? safeText(packPriceNode.textContent) : null,
        listPriceText: listPriceNode ? safeText(listPriceNode.textContent) : safeTexts.find(text => /(?:antes|lista|minorista|regular)/i.test(text)) ?? null,
      });
    }
    return cards;
  }

  function chooseUnitPriceNode(nodes) {
    const currencyKind = value => {
      const text = safeText(value);
      const hasUsd = /\bUSD\b|U\$S|US\$/i.test(text);
      const hasArs = /\bARS\b|ARG\s*\$|AR\$/i.test(text) || (text.includes('$') && !hasUsd);
      if (hasArs && hasUsd) return 'mixed';
      if (hasArs) return 'ARS';
      if (hasUsd) return 'USD';
      return null;
    };
    const depth = node => { let value = 0; for (let parent = node; parent; parent = parent.parentElement) value += 1; return value; };
    const sorted = nodes.filter(node => node && !node.closest(`${LIST_PRICE_SELECTORS},[class*="bulto"],[class*="pack"],[class*="bulk"],[class*="case"]`))
      .sort((left, right) => depth(right) - depth(left));
    return sorted.find(node => currencyKind(node.textContent) === 'ARS')
      ?? sorted.find(node => currencyKind(node.textContent) === 'USD')
      ?? sorted.find(node => currencyKind(node.textContent) !== 'mixed')
      ?? null;
  }

  function imageArea(image) {
    const rect = image.getBoundingClientRect?.();
    const width = Math.max(Number(image.naturalWidth) || 0, Number(rect?.width) || 0, Number(image.getAttribute('width')) || 0);
    const height = Math.max(Number(image.naturalHeight) || 0, Number(rect?.height) || 0, Number(image.getAttribute('height')) || 0);
    return width * height;
  }

  function isLikelyProductImage(image) {
    const identity = `${image.className ?? ''} ${image.id ?? ''} ${image.alt ?? ''} ${image.getAttribute('title') ?? ''}`;
    if (/\b(?:logo|icon|badge|watermark|brand[-_ ]?mark|avatar)\b/i.test(identity)) return false;
    const rect = image.getBoundingClientRect?.();
    const renderedWidth = Number(rect?.width) || Number(image.getAttribute('width')) || 0;
    const renderedHeight = Number(rect?.height) || Number(image.getAttribute('height')) || 0;
    const naturalWidth = Number(image.naturalWidth) || 0;
    const naturalHeight = Number(image.naturalHeight) || 0;
    if (naturalWidth > 0 && naturalHeight > 0 && renderedWidth === 0 && renderedHeight === 0) return false;
    if (renderedWidth > 0 && renderedHeight > 0 && renderedWidth <= 48 && renderedHeight <= 48) return false;
    if (naturalWidth > 0 && naturalHeight > 0 && naturalWidth <= 48 && naturalHeight <= 48) return false;
    return true;
  }

  function visible(node) {
    if (!node || node.hidden || node.getAttribute('aria-hidden') === 'true') return false;
    const view = node.ownerDocument?.defaultView;
    if (view?.getComputedStyle) {
      const style = view.getComputedStyle(node);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
    }
    return true;
  }

  function safeText(value) {
    return decodeHtmlEntities(String(value ?? '')).replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT_LENGTH);
  }

  function collectSafeText(node) {
    const view = node.ownerDocument?.defaultView;
    const walker = node.ownerDocument.createTreeWalker(node, view?.NodeFilter?.SHOW_TEXT ?? 4);
    const values = [];
    let current;
    while ((current = walker.nextNode())) {
      const parent = current.parentElement;
      if (!parent || parent.closest(UNSAFE_DOM) || !visible(parent)) continue;
      const text = safeText(current.nodeValue);
      if (text) values.push(text);
    }
    return values;
  }

  function bestSrcsetCandidate(value) {
    if (typeof value !== 'string' || !value.trim()) return null;
    const candidates = value.split(',').map((candidate, index) => {
      const [url, descriptor] = candidate.trim().split(/\s+/, 2);
      if (!url) return null;
      const amount = Number.parseFloat(descriptor || '1');
      const score = Number.isFinite(amount) ? amount : 1;
      return { url, score, index };
    }).filter(Boolean);
    candidates.sort((left, right) => right.score - left.score || left.index - right.index);
    return candidates[0]?.url ?? null;
  }

  function deduplicateCards(cards) {
    const found = new Map();
    for (const card of cards) {
      const normalized = normalizeName(card.title);
      const labeledPrices = parseLabeledPrices(card.priceText, { currency: card.currency, pageUrl: card.url });
      const parsed = parsePrice(labeledPrices?.wholesale ?? card.priceText, { currency: card.currency, pageUrl: card.url });
      const explicitCode = card.code ? String(card.code).trim() : null;
      const code = explicitCode || normalized.altCode;
      const row = {
        key: '', code: code ? code.slice(0, 100) : null, altCode: normalized.altCode,
        name: normalized.name, price: parsed.price,
        listPrice: labeledPrices?.retail ?? (card.listPriceText ? parsePrice(card.listPriceText, { currency: card.currency, pageUrl: card.url }).price : null),
        currency: parsed.currency, category: card.category ? normalizeCategory(card.category) : null,
        brand: card.brand ? safeText(card.brand) : null,
        imageUrl: (card.imageUrls ?? []).map(image => normalizeImage(image, card.url)).find(Boolean) ?? null,
        images: [...new Set((card.imageUrls ?? []).map(image => normalizeImage(image, card.url)).filter(Boolean))].slice(0, 5),
        url: normalizeImage(card.url, card.url), packSize: parsePackSize(card.packText),
        packPrice: card.packPriceText ? parsePrice(card.packPriceText, { pageUrl: card.url }).price : null,
        packCurrency: card.packPriceText ? parsePrice(card.packPriceText, { pageUrl: card.url }).currency : null,
        notes: normalized.notes,
        priceOptions: labeledPrices?.options ?? null,
        needsPriceReview: parsed.needsReview, raw: safeText([card.title, card.priceText, card.code, card.category].filter(Boolean).join(' | ')),
      };
      if (!row.name) continue;
      row.key = buildKey(row);
      const previous = found.get(row.key);
      if (!previous || productScore(row) > productScore(previous)) found.set(row.key, row);
    }
    return [...found.values()];
  }

  function productScore(row) {
    return (row.name ? 4 : 0) + (row.price ? 4 : 0) + (row.imageUrl ? 3 : 0) + (row.code ? 2 : 0) + (row.category ? 1 : 0) + (row.brand ? 1 : 0);
  }

  function extractStructured(document) {
    const values = [];
    for (const script of document.querySelectorAll('script[type="application/ld+json"],script#__NEXT_DATA__,script#__NUXT_DATA__,script[type="application/json"]')) {
      try { values.push(JSON.parse(script.textContent ?? '')); } catch { /* Ignore incomplete application state. */ }
    }
    for (const script of document.querySelectorAll('script:not([src])')) {
      const text = script.textContent ?? '';
      if (!/(?:__INITIAL_STATE__|__NEXT_DATA__|__NUXT__|__APOLLO_STATE__)/.test(text)) continue;
      const match = text.match(/(?:window\.)?(?:__INITIAL_STATE__|__NEXT_DATA__|__NUXT__|__APOLLO_STATE__)\s*=\s*({[\s\S]*?});?\s*$/);
      if (match) { try { values.push(JSON.parse(match[1])); } catch { /* Source state is not necessarily JSON. */ } }
    }
    const microdata = [...document.querySelectorAll('[itemtype*="Product" i]')].map(node => ({
      name: node.querySelector('[itemprop="name"]')?.textContent,
      sku: node.querySelector('[itemprop="sku"]')?.textContent,
      category: node.querySelector('[itemprop="category"]')?.textContent,
      image: node.querySelector('[itemprop="image"]')?.getAttribute('content') || node.querySelector('[itemprop="image"]')?.getAttribute('src'),
      offers: { price: node.querySelector('[itemprop="price"]')?.getAttribute('content') || node.querySelector('[itemprop="price"]')?.textContent, priceCurrency: node.querySelector('[itemprop="priceCurrency"]')?.getAttribute('content') },
      url: node.querySelector('[itemprop="url"]')?.getAttribute('href'),
    }));
    if (microdata.length) values.push(microdata);
    return values;
  }

  function extractSupplierProducts(evidence = {}) {
    const pageUrl = typeof evidence.url === 'string' ? evidence.url : '';
    const dom = Array.isArray(evidence.cards) ? deduplicateCards(evidence.cards) : [];
    const sources = [];
    const jsonProducts = [];
    for (const response of evidence.jsonResponses ?? []) {
      const payload = typeof response === 'string' ? parseJson(response) : response?.body ?? response?.json ?? response;
      if (payload) extractObjects(payload, pageUrl, jsonProducts);
    }
    const structuredProducts = [];
    for (const payload of evidence.structuredData ?? []) extractObjects(payload, pageUrl, structuredProducts);
    const byKey = new Map();
    for (const product of [...jsonProducts, ...structuredProducts, ...dom]) {
      if (product.price === null) product.needsPriceReview = true;
      if (!product.key) product.key = buildKey(product);
      const previous = byKey.get(product.key);
      if (!previous || productScore(product) > productScore(previous)) byKey.set(product.key, product);
    }
    const items = [...byKey.values()].slice(0, MAX_PRODUCTS);
    if (jsonProducts.length) sources.push('network-json');
    if (structuredProducts.length) sources.push('structured-data');
    if (dom.length) sources.push('dom-cards');
    const warnings = [];
    if (!items.length) warnings.push('No encontramos productos en esta página. Si requiere clave o JavaScript, iniciá sesión en el proveedor y volvé a leer desde su página.');
    if (items.some(item => item.price === null)) warnings.push('Hay productos sin precio; quedaron marcados para revisar y no se importan como costo cero.');
    if (items.some(item => item.needsPriceReview && item.price !== null)) warnings.push('Hay precios superiores a $5.000.000 o que necesitan revisión.');
    if (/mayorista/i.test(evidence.pageText ?? '') && /minorista/i.test(evidence.pageText ?? '')) warnings.push('La página muestra precios mayoristas y minoristas; revisá cuál corresponde antes de continuar.');
    return { items, source: [...new Set(sources)], warnings, reportedTotal: extractReportedTotal(evidence.pageText ?? '') };
  }

  function parseJson(value) { try { return JSON.parse(value); } catch { return null; } }

  function readPage(document, jsonResponses = []) {
    const cards = collectDomEvidence(document);
    const structuredData = extractStructured(document);
    const pageText = document.body ? collectSafeText(document.body).join(' ') : '';
    // Totals are sometimes rendered in controls that the supplier initially hides or reveals late.
    // Their short labels are safe evidence even when the control itself is not currently actionable.
    const controlText = [...document.querySelectorAll('button,[role="button"],[role="tab"]')].map(control => safeText(control.textContent)).join(' ');
    return extractSupplierProducts({ url: document.location?.href ?? '', cards, structuredData, jsonResponses, pageText: `${pageText} ${controlText}` });
  }

  const api = { MAX_PRODUCTS, collectDomEvidence, decodeHtmlEntities, extractSupplierProducts, normalizeName, normalizeImage, normalizeCategory, normalizeCurrency, parseLabeledPrices, parsePrice, readPage };
  globalThis.RivaStockProductExtract = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
