/// <reference types="vite/client" />
import { describe, it, expect } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { THEMES, makeData } from './fixture';

// The ten pages are rendered to markup and compared with the files in
// __recorded__/, which were taken before work entries were grouped. A page whose
// companies each have one position must not change at all.
const pages = import.meta.glob('../../app/themes/*/{portfolio,targeted}.tsx');

describe.each(THEMES)('%s', (theme) => {
  it.each(['portfolio', 'targeted'] as const)('%s page is unchanged', async (kind) => {
    const load = pages[`../../app/themes/${theme}/${kind}.tsx`];
    const Page = ((await load()) as { default: React.ComponentType<{ data: unknown }> }).default;
    const html = renderToStaticMarkup(<Page data={makeData(theme, kind)} />);
    await expect(html).toMatchFileSnapshot(`./__recorded__/${theme}-${kind}.html`);
  });
});
