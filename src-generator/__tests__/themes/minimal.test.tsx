/// <reference types="vite/client" />
import { describe, it, expect } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { THEMES } from './fixture';
import type { PortfolioData } from '@/types/portfolio';
import minimal from './minimal-data.json';

// Entries saved with only what is needed (the admin forms allow it): a skill list with no
// category, an education with only an institution, work with only a company or a title,
// a company group in which no position has a company, a person with only a name. The data
// is what the API makes of such a profile (src-api/tests/unit/test_minimal_entries.py
// keeps it so). No page may show an empty heading, a stray separator or a word that is a
// programming leftover.
const pages = import.meta.glob('../../app/themes/*/{portfolio,targeted}.tsx');

async function render(theme: string, kind: 'portfolio' | 'targeted') {
  const data = JSON.parse(JSON.stringify(minimal)) as PortfolioData;
  data.theme = { name: theme };
  data.siteType = kind;
  if (kind === 'targeted') data.jobPosting = { company: 'Example Co', title: 'Engineer', description: 'Build things.' };
  const Page = ((await pages[`../../app/themes/${theme}/${kind}.tsx`]()) as { default: React.ComponentType<{ data: PortfolioData }> }).default;
  return renderToStaticMarkup(<Page data={data} />);
}

describe.each(THEMES)('%s', (theme) => {
  it.each(['portfolio', 'targeted'] as const)('%s page shows minimal entries cleanly', async (kind) => {
    const html = await render(theme, kind);

    // Nothing empty where a heading or a line of text should be.
    expect(html).not.toMatch(/<(h[1-6]|p|li|a|span)(\s[^>]*)?><\/\1>/);
    for (const leftover of ['undefined', 'null', 'None', 'NaN', '[object']) expect(html).not.toContain(leftover);

    // The one field an entry has is its heading (in the sections this page has).
    const headings: Record<string, string[]> = {
      experience: ['OnlyCo', 'Only Title'],
      education: ['Only Uni', 'Only Degree', 'Physics'],
      volunteer: ['Org only', 'Role only'],
      projects: ['Proj only'],
      certifications: ['Cert only'],
      awards: ['Award only'],
    };
    expect(html).toContain('id="experience"');
    expect(html).toContain('id="education"');
    for (const [section, names] of Object.entries(headings)) {
      if (!html.includes(`id="${section}"`)) continue;
      for (const name of names) expect(html).toMatch(new RegExp(`<h3[^>]*>${name}</h3>`));
    }
    expect(html).toMatch(/<h3[^>]*>Tools<\/h3>/);
    expect(html).toContain('>Go<');

    // "BSc in Maths" is said only when both exist; a field alone has no "in" before it.
    expect(html).toMatch(/<h3[^>]*>BSc in Maths<\/h3>|<p[^>]*>BSc in Maths<\/p>/);
    expect(html).not.toMatch(/>\s*in Physics/);

    // Positions of one company-less group stand together with no heading of their own.
    expect(html).toContain('Consultant');
    expect(html).toContain('Advisor');
  });
});
