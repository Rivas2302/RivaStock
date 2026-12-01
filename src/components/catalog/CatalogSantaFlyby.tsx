import './catalogSantaFlyby.css';

interface CatalogSantaFlybyProps {
  animated: boolean;
  preview?: boolean;
}

export default function CatalogSantaFlyby({ animated, preview = false }: CatalogSantaFlybyProps) {
  return <span
    aria-hidden="true"
    className={['catalog-santa-flyby', preview && 'catalog-santa-flyby--preview'].filter(Boolean).join(' ')}
    data-animated={animated ? 'true' : 'false'}
  >🦌🛷🎅</span>;
}
