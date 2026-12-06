import type { CSSProperties } from 'react';
import './catalogChristmasDecorations.css';

interface CatalogChristmasDecorationsProps {
  animated: boolean;
  showSnow?: boolean;
  showLights?: boolean;
  variant?: 'hero' | 'card' | 'announcement' | 'product-preview';
  className?: string;
}

const LIGHTS = [
  { x: 48, y: 18, color: 'gold' },
  { x: 145, y: 32, color: 'red' },
  { x: 244, y: 20, color: 'green' },
  { x: 342, y: 27, color: 'warm' },
  { x: 440, y: 38, color: 'red' },
  { x: 540, y: 30, color: 'gold' },
  { x: 640, y: 19, color: 'green' },
  { x: 740, y: 17, color: 'warm' },
  { x: 840, y: 29, color: 'red' },
  { x: 940, y: 37, color: 'gold' },
  { x: 1040, y: 26, color: 'green' },
  { x: 1140, y: 18, color: 'warm' },
] as const;

const DEFAULT_SNOW = Array.from({ length: 6 }, (_, index) => index);
const PRODUCT_PREVIEW_SNOW = Array.from({ length: 18 }, (_, index) => index);

export default function CatalogChristmasDecorations({ animated, showSnow = false, showLights = true, variant = 'hero', className = '' }: CatalogChristmasDecorationsProps) {
  const snow = variant === 'product-preview' ? PRODUCT_PREVIEW_SNOW : DEFAULT_SNOW;
  return <div aria-hidden="true" className={['catalog-christmas-decorations', `catalog-christmas-decorations--${variant}`, className].filter(Boolean).join(' ')} data-animated={animated ? 'true' : 'false'}>
    {showLights && <svg className="catalog-christmas-decorations__garland" viewBox="0 0 1200 120" preserveAspectRatio="none">
      <path className="catalog-christmas-decorations__wire" d="M0 10 C120 44 205 3 300 23 S485 49 600 27 S780 5 900 28 S1080 43 1200 16"/>
      {LIGHTS.map(({ x, y, color }, index) => <g key={x} className={`catalog-christmas-decorations__bulb catalog-christmas-decorations__bulb--${color}`} style={{ '--bulb-delay': `${index * 0.16}s` } as CSSProperties}>
        <path className="catalog-christmas-decorations__socket" d={`M${x} ${y - 2}v9`}/>
        <path className="catalog-christmas-decorations__bulb-glass" d={`M${x - 3} ${y + 6}C${x - 4.5} ${y + 12} ${x - 6} ${y + 20} ${x - 6} ${y + 26}a6 6 0 0 0 12 0c0-6-1.5-14-3-20z`}/>
      </g>)}
    </svg>}
    {showSnow && snow.map((index) => <i key={index} className="catalog-christmas-decorations__preview-snow" style={{ left: (variant === 'product-preview' ? 4 + index * 5.4 : 8 + index * 16) + '%', '--snow-delay': String(index * (variant === 'product-preview' ? -0.42 : -0.7)) + 's' } as CSSProperties}/>) }
  </div>;
}
