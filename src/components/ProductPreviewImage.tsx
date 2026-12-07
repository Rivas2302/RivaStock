import { useState, type ComponentPropsWithoutRef } from 'react';
import { getProductThumbnailUrl } from '../lib/productPhotos';
import { supabaseProjectUrl } from '../lib/supabase';

function previewUrl(source: string): string {
  try {
    const url = new URL(source);
    if (
      url.origin === new URL(supabaseProjectUrl).origin &&
      /^\/storage\/v1\/object\/public\/assets\/[^/]+\/products\/[^/]+\/.+\.(?:webp|jpe?g|png)$/i.test(url.pathname)
    ) {
      return getProductThumbnailUrl(source);
    }
  } catch {
    // Relative paths and external images keep their original source.
  }
  return source;
}

type ProductPreviewImageProps = Omit<ComponentPropsWithoutRef<'img'>, 'src' | 'srcSet'> & {
  src?: string;
};

export function ProductPreviewImage({ src, ...props }: ProductPreviewImageProps) {
  if (!src) return null;
  return <PreviewImage key={src} src={src} {...props} />;
}

function PreviewImage({
  src,
  loading = 'lazy',
  decoding = 'async',
  referrerPolicy = 'no-referrer',
  onError,
  ...props
}: ProductPreviewImageProps & { src: string }) {
  const [useOriginal, setUseOriginal] = useState(false);
  const candidate = useOriginal ? src : previewUrl(src);

  return (
    <img
      {...props}
      src={candidate}
      loading={loading}
      decoding={decoding}
      referrerPolicy={referrerPolicy}
      onError={event => {
        if (candidate !== src) {
          setUseOriginal(true);
          return;
        }
        onError?.(event);
      }}
    />
  );
}
