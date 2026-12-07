import type { CSSProperties } from 'react';
import './rivaTechHolidaySnow.css';

interface RivaTechHolidaySnowProps {
  animated: boolean;
  className?: string;
}

const SNOWFLAKES = Array.from({ length: 34 }, (_, index) => index);

export default function RivaTechHolidaySnow({ animated, className }: RivaTechHolidaySnowProps) {
  return <div
    aria-hidden="true"
    className={['riva-holiday-snow-layer', className].filter(Boolean).join(' ')}
    data-animated={animated ? 'true' : 'false'}
  >
    {SNOWFLAKES.map(index => {
      const left = (index * 47 + 7) % 100;
      const top = (index * 61 + 9) % 100;
      const size = 3 + ((index * 7) % 6);
      const duration = 9 + ((index * 11) % 12);
      const delay = ((index * 17) % 21) + 1;
      const drift = ((index * 13) % 72) - 36;
      const style = {
        '--snow-left': `${left}%`,
        '--snow-top': `${top}%`,
        '--snow-size': `${size}px`,
        '--snow-duration': `${duration}s`,
        '--snow-delay': `-${delay}s`,
        '--snow-drift': `${drift}px`,
        '--snow-opacity': .3 + ((index * 5) % 6) * .1,
      } as CSSProperties;

      return <i key={index} className="riva-holiday-snowflake" style={style}/>;
    })}
  </div>;
}
