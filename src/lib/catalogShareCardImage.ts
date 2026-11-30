export interface CatalogShareCardImageOptions {
  businessName: string;
  logoUrl?: string | null;
  productImageUrls: string[];
  accentColor?: string;
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.crossOrigin = 'anonymous';
    image.decoding = 'async';
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('No se pudo cargar una de las fotos del catálogo.'));
    image.src = url;
  });
}

function roundedPath(context: CanvasRenderingContext2D, x: number, y: number, width: number, height: number, radius: number): void {
  const r = Math.min(radius, width / 2, height / 2);
  context.beginPath();
  context.moveTo(x + r, y);
  context.arcTo(x + width, y, x + width, y + height, r);
  context.arcTo(x + width, y + height, x, y + height, r);
  context.arcTo(x, y + height, x, y, r);
  context.arcTo(x, y, x + width, y, r);
  context.closePath();
}

function drawCoverImage(context: CanvasRenderingContext2D, image: HTMLImageElement, x: number, y: number, width: number, height: number): void {
  const scale = Math.max(width / image.naturalWidth, height / image.naturalHeight);
  const sourceWidth = width / scale;
  const sourceHeight = height / scale;
  const sourceX = (image.naturalWidth - sourceWidth) / 2;
  const sourceY = (image.naturalHeight - sourceHeight) / 2;
  context.drawImage(image, sourceX, sourceY, sourceWidth, sourceHeight, x, y, width, height);
}

function drawContainedImage(context: CanvasRenderingContext2D, image: HTMLImageElement, x: number, y: number, width: number, height: number): void {
  const scale = Math.min(width / image.naturalWidth, height / image.naturalHeight);
  const drawWidth = image.naturalWidth * scale;
  const drawHeight = image.naturalHeight * scale;
  context.drawImage(image, x + (width - drawWidth) / 2, y + (height - drawHeight) / 2, drawWidth, drawHeight);
}

export async function createCatalogShareCardImage(options: CatalogShareCardImageOptions): Promise<Blob> {
  const urls = [...new Set(options.productImageUrls.filter(Boolean))].slice(0, 4);
  if (urls.length < 2) throw new Error('Necesitás al menos dos productos con foto para crear la tarjeta. También podés subir una imagen propia.');

  const loaded = await Promise.allSettled(urls.map(loadImage));
  const productImages = loaded.flatMap(result => result.status === 'fulfilled' ? [result.value] : []);
  if (productImages.length < 2) throw new Error('No se pudieron cargar suficientes fotos. Subí una imagen propia para la tarjeta.');

  let logo: HTMLImageElement | null = null;
  if (options.logoUrl) {
    try { logo = await loadImage(options.logoUrl); } catch { /* The business name remains a clear brand fallback. */ }
  }

  const canvas = document.createElement('canvas');
  canvas.width = 1200;
  canvas.height = 630;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('No se pudo crear la tarjeta para compartir.');

  const background = context.createLinearGradient(0, 0, 1200, 630);
  background.addColorStop(0, '#101827');
  background.addColorStop(1, '#182842');
  context.fillStyle = background;
  context.fillRect(0, 0, 1200, 630);

  const glow = context.createRadialGradient(240, 260, 20, 280, 280, 460);
  glow.addColorStop(0, `${/^#[\da-f]{6}$/i.test(options.accentColor ?? '') ? options.accentColor : '#4F6BED'}44`);
  glow.addColorStop(1, 'transparent');
  context.fillStyle = glow;
  context.fillRect(0, 0, 570, 630);

  const accent = /^#[\da-f]{6}$/i.test(options.accentColor ?? '') ? options.accentColor! : '#8196FF';
  const brandName = options.businessName.trim() || 'Tu negocio';
  const logoX = 70;
  const logoY = 88;
  roundedPath(context, logoX, logoY, 76, 76, 20);
  context.fillStyle = '#FFFFFF';
  context.fill();
  if (logo) {
    context.save();
    roundedPath(context, logoX + 5, logoY + 5, 66, 66, 16);
    context.clip();
    drawContainedImage(context, logo, logoX + 5, logoY + 5, 66, 66);
    context.restore();
  } else {
    context.fillStyle = '#182842';
    context.font = '700 40px Arial, sans-serif';
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    context.fillText(brandName.slice(0, 1).toLocaleUpperCase(), logoX + 38, logoY + 40);
  }

  context.textAlign = 'left';
  context.textBaseline = 'alphabetic';
  context.fillStyle = '#F8FAFC';
  context.font = '700 32px Arial, sans-serif';
  context.fillText(brandName, 166, 132, 350);

  context.fillStyle = accent;
  context.font = '700 17px Arial, sans-serif';
  context.letterSpacing = '2px';
  context.fillText('CATÁLOGO ONLINE', 70, 300);
  context.letterSpacing = '0px';

  context.fillStyle = '#FFFFFF';
  context.font = '700 50px Arial, sans-serif';
  context.fillText('Encontrá algo', 70, 366, 450);
  context.fillText('que te guste', 70, 424, 450);

  context.fillStyle = '#CBD5E1';
  context.font = '400 20px Arial, sans-serif';
  context.fillText('Productos para elegir y consultar.', 70, 478, 450);

  const tiles = productImages.length === 2
    ? [{ x: 570, y: 72, width: 270, height: 472 }, { x: 858, y: 72, width: 270, height: 472 }]
    : productImages.length === 3
      ? [{ x: 570, y: 72, width: 270, height: 224 }, { x: 858, y: 72, width: 270, height: 224 }, { x: 714, y: 320, width: 270, height: 224 }]
      : [{ x: 570, y: 72, width: 270, height: 224 }, { x: 858, y: 72, width: 270, height: 224 }, { x: 570, y: 320, width: 270, height: 224 }, { x: 858, y: 320, width: 270, height: 224 }];
  productImages.forEach((image, index) => {
    const { x, y, width, height } = tiles[index];
    context.save();
    roundedPath(context, x, y, width, height, 22);
    context.clip();
    drawCoverImage(context, image, x, y, width, height);
    context.restore();
    roundedPath(context, x, y, width, height, 22);
    context.strokeStyle = 'rgba(255,255,255,.2)';
    context.lineWidth = 2;
    context.stroke();
  });

  return await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(blob => {
      canvas.width = 0;
      canvas.height = 0;
      if (blob) resolve(blob);
      else reject(new Error('No se pudo exportar la tarjeta. Revisá que las fotos sean públicas y probá de nuevo.'));
    }, 'image/png');
  });
}
