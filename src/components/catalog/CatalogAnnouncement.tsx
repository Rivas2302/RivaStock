import type { CSSProperties } from 'react';
import CatalogChristmasDecorations from './CatalogChristmasDecorations';
import './catalogAnnouncement.css';

interface CatalogAnnouncementProps {
  text: string;
  backgroundColor: string;
  textColor: string;
  christmas?: boolean;
  animated?: boolean;
}

export default function CatalogAnnouncement({ text, backgroundColor, textColor, christmas = false, animated = false }: CatalogAnnouncementProps) {
  const message = text.trim();
  if (!message && !christmas) return null;

  return <div data-testid="catalog-announcement" className={['catalog-announcement', christmas && 'catalog-announcement--christmas'].filter(Boolean).join(' ')} role="note" aria-label={message || 'Luces de Navidad'} style={{ '--catalog-announcement-background': backgroundColor, '--catalog-announcement-ink': textColor } as CSSProperties}>
    {christmas && <CatalogChristmasDecorations animated={animated} variant="announcement"/>}
    {message && <><span className="sr-only">{message}</span><span className="catalog-announcement__track" aria-hidden="true"><span>{message}</span><span>{message}</span></span></>}
  </div>;
}
