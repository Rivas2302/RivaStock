import { Upload } from 'tus-js-client';
import { assertStorageUploadAllowed } from './platformStorage';
import { supabase, supabaseProjectUrl } from './supabase';

export const CATALOG_VIDEO_BUCKET = 'catalog-media';
export const MAX_CATALOG_VIDEO_BYTES = 50 * 1024 * 1024;

function getCatalogVideoType(file: File): { contentType: 'video/mp4' | 'video/webm'; extension: 'mp4' | 'webm' } {
  const mimeType = file.type.toLowerCase();
  const extension = file.name.split('.').pop()?.toLowerCase();
  if (mimeType && mimeType !== 'application/octet-stream' && mimeType !== 'video/mp4' && mimeType !== 'video/webm') {
    throw new Error('El video debe estar en formato MP4 o WebM.');
  }

  if (mimeType === 'video/webm') return { contentType: 'video/webm', extension: 'webm' };
  if (mimeType === 'video/mp4') return { contentType: 'video/mp4', extension: 'mp4' };
  if (extension === 'webm') return { contentType: 'video/webm', extension: 'webm' };
  if (extension === 'mp4') return { contentType: 'video/mp4', extension: 'mp4' };
  throw new Error('Elegí un video MP4 o WebM.');
}

function getResumableUploadEndpoint(): string {
  const projectUrl = new URL(supabaseProjectUrl);
  if (projectUrl.hostname.endsWith('.supabase.co')) {
    projectUrl.hostname = projectUrl.hostname.replace(/\.supabase\.co$/, '.storage.supabase.co');
  }
  return `${projectUrl.origin}/storage/v1/upload/resumable`;
}

export async function uploadCatalogHeroVideo(
  file: File,
  ownerUid: string,
  onProgress: (progress: number) => void,
  signal?: AbortSignal,
): Promise<string> {
  if (file.size <= 0) throw new Error('El archivo de video está vacío.');
  if (file.size > MAX_CATALOG_VIDEO_BYTES) throw new Error('El video debe pesar 50 MB o menos.');
  const { contentType, extension } = getCatalogVideoType(file);
  await assertStorageUploadAllowed(CATALOG_VIDEO_BUCKET, file.size);

  const { data, error } = await supabase.auth.getSession();
  if (error) throw error;
  if (!data.session?.access_token) throw new Error('La sesión venció. Volvé a iniciar sesión para subir el video.');

  const path = `${ownerUid}/hero/${crypto.randomUUID()}.${extension}`;
  const upload = new Upload(file, {
    endpoint: getResumableUploadEndpoint(),
    headers: { authorization: `Bearer ${data.session.access_token}` },
    metadata: {
      bucketName: CATALOG_VIDEO_BUCKET,
      objectName: path,
      contentType,
      cacheControl: '31536000',
    },
    chunkSize: 6 * 1024 * 1024,
    retryDelays: [0, 3000, 5000, 10000, 20000],
    uploadDataDuringCreation: true,
    removeFingerprintOnSuccess: true,
    onProgress: (uploaded, total) => onProgress(total > 0 ? Math.round((uploaded / total) * 100) : 0),
  });

  try {
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const finish = (callback: () => void) => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener('abort', abortUpload);
        callback();
      };
      const abortUpload = () => {
        void upload.abort(true).catch(() => undefined).finally(() => finish(() => reject(new DOMException('Carga cancelada.', 'AbortError'))));
      };
      upload.options.onSuccess = () => finish(resolve);
      upload.options.onError = uploadError => finish(() => reject(uploadError));
      if (signal?.aborted) {
        abortUpload();
        return;
      }
      signal?.addEventListener('abort', abortUpload, { once: true });
      upload.start();
    });
  } catch (reason) {
    await upload.abort(true).catch(() => undefined);
    await supabase.storage.from(CATALOG_VIDEO_BUCKET).remove([path]).catch(() => undefined);
    throw reason;
  }

  return supabase.storage.from(CATALOG_VIDEO_BUCKET).getPublicUrl(path).data.publicUrl;
}

export async function deleteCatalogHeroVideo(url: string): Promise<void> {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(url);
  } catch {
    return;
  }
  const projectHostname = new URL(supabaseProjectUrl).hostname;
  const isProjectStorageHost = parsedUrl.hostname === projectHostname
    || parsedUrl.hostname === projectHostname.replace(/\.supabase\.co$/, '.storage.supabase.co');
  const prefix = `/storage/v1/object/public/${CATALOG_VIDEO_BUCKET}/`;
  if (parsedUrl.protocol !== 'https:' || !isProjectStorageHost || !parsedUrl.pathname.startsWith(prefix)) return;

  const path = decodeURIComponent(parsedUrl.pathname.slice(prefix.length));
  if (!path || path.split('/')[0] === '') return;
  const { error } = await supabase.storage.from(CATALOG_VIDEO_BUCKET).remove([path]);
  if (error) throw new Error('No se pudo quitar el video anterior del almacenamiento.');
}
