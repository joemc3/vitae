/// <reference types="vite/client" />
import { describe, it, expect } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { THEMES, makeData } from './fixture';
import type { PortfolioData } from '@/types/portfolio';

const pages = import.meta.glob('../../app/themes/*/{portfolio,targeted}.tsx');

// Two positions at one company (the second stored under another name, as when grouped by
// hand), then a company with one.
function grouped(theme: string, kind: 'portfolio' | 'targeted'): PortfolioData {
  const data = makeData(theme, kind);
  const [lead, engineer, junior] = data.workExperience;
  data.workExperienceGroups = [
    {
      company: 'Northwind Works',
      positions: [
        { ...lead, showCompany: false },
        { ...engineer, company: 'Harbor Light Labs', showCompany: true },
      ],
    },
    { company: junior.company, positions: [{ ...junior, showCompany: false }] },
  ];
  return data;
}

async function render(theme: string, kind: 'portfolio' | 'targeted', data: PortfolioData) {
  const Page = ((await pages[`../../app/themes/${theme}/${kind}.tsx`]()) as { default: React.ComponentType<{ data: PortfolioData }> }).default;
  return renderToStaticMarkup(<Page data={data} />);
}

describe.each(THEMES)('%s', (theme) => {
  it.each(['portfolio', 'targeted'] as const)('%s page shows the company once with its positions below', async (kind) => {
    const html = await render(theme, kind, grouped(theme, kind));
    const experience = html.slice(html.indexOf('id="experience"'));
    const section = experience.slice(0, experience.indexOf('</section>'));

    // The company is a heading, once; the positions are below it, in the order given.
    expect(section.match(/Northwind Works/g)).toHaveLength(1);
    expect(section).toMatch(/<h3[^>]*>Northwind Works<\/h3>/);
    const order = ['Northwind Works', 'Lead Engineer', 'Software Engineer', 'Fernhill Studio'].map((t) => section.indexOf(t));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(order.every((i) => i >= 0)).toBe(true);

    // A position under a really different name carries its own, and nothing else does.
    expect(section.match(/Harbor Light Labs/g)).toHaveLength(1);

    // Its highlights are there, and no dates belong to the company itself.
    expect(section).toContain('Cut deploy time from 40 to 9 minutes.');
    expect(section).toContain('Built the billing service.');
    expect(section).not.toMatch(/<h3[^>]*>Northwind Works<\/h3><[^>]*><span[^>]*>/);
  });

  it.each(['portfolio', 'targeted'] as const)('%s page: a company with one position is as a single entry', async (kind) => {
    const data = makeData(theme, kind);
    data.workExperienceGroups = data.workExperience.map((p) => ({ company: p.company, positions: [{ ...p, showCompany: false }] }));
    const withGroups = await render(theme, kind, data);
    delete data.workExperienceGroups;
    expect(withGroups).toBe(await render(theme, kind, data));
  });
});
