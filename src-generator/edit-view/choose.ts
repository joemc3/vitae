/// <reference types="vite/client" />
import type React from 'react';
import type { PortfolioData } from '@/types/portfolio';
import { FONTS } from './fonts';

type Page = React.ComponentType<{ data: PortfolioData }>;

const pages = import.meta.glob<{ default: Page }>('../app/themes/*/{portfolio,targeted}.tsx', { eager: true });

/**
 * The page and the theme (its fonts) for the data, chosen as `app/page.tsx` does: the theme
 * by its lower-case name, Onyx for one that is not known, the targeted page for a targeted
 * site and the portfolio for anything else. A test compares the two.
 */
export function pageFor(data: PortfolioData): { theme: string; Page: Page } {
  const asked = String(data?.theme?.name ?? '').toLowerCase();
  const theme = Object.hasOwn(FONTS, asked) ? asked : 'onyx';
  const kind = data.siteType === 'targeted' ? 'targeted' : 'portfolio';
  return { theme, Page: pages[`../app/themes/${theme}/${kind}.tsx`].default };
}
