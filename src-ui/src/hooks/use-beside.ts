import { useEffect, useState } from 'react';

/** Whether the window matches a media query: the panel stands beside the page from a width on, under it otherwise. */
export function useBeside(query: string): boolean {
  const [beside, setBeside] = useState(() => !!window.matchMedia?.(query).matches);
  useEffect(() => {
    const list = window.matchMedia?.(query);
    if (!list) return;
    const change = () => setBeside(list.matches);
    change();
    list.addEventListener?.('change', change);
    return () => list.removeEventListener?.('change', change);
  }, [query]);
  return beside;
}
