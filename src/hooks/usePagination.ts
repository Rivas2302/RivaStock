import { useState } from 'react';
import { pageBounds } from '../lib/pagination';

/** Only bounds rendering. Keep original rows for totals, search and exports. */
export function usePagination<T>(items: T[], pageSize = 50, pageIdentity: unknown = items) {
  const [selection, setSelection] = useState<{ identity: unknown; page: number }>({ identity: pageIdentity, page: 0 });
  // A changed identity resets synchronously, without an effect or an intermediate stale page.
  // Callers can keep the same identity when values refresh but the listed records stay the same.
  const bounds = pageBounds(items.length, selection.identity === pageIdentity ? selection.page : 0, pageSize);
  return {
    ...bounds,
    total: items.length,
    rows: items.slice(bounds.start, bounds.end),
    setPage: (page: number) => setSelection({ identity: pageIdentity, page }),
  };
}
