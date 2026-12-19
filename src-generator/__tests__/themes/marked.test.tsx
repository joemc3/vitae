/// <reference types="vite/client" />
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import React from 'react';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import postcss from 'postcss';
import { renderToStaticMarkup } from 'react-dom/server';
import type { PortfolioData } from '@/types/portfolio';
import { setMarks } from '@/lib/mark';
import { pageFor } from '../../edit-view/choose';
import { FONTS, stylesheetUrl } from '../../edit-view/fonts';
import { THEMES } from './fixture';
import marked from './marked-data.json';

// The editing view draws the ten pages with marks: spans that say which text of the content
// each one is. Marks are only added; without them a page is what it always was. The data is
// what the API's transform gives for an invented person (test_marked_data.py checks that).
const ROOT = path.resolve(__dirname, '../..');
const KINDS = ['portfolio', 'targeted'] as const;
const pages = import.meta.glob('../../app/themes/*/{portfolio,targeted}.tsx');

type Page = React.ComponentType<{ data: PortfolioData }>;

function dataFor(theme: string, kind: (typeof KINDS)[number], change?: (data: PortfolioData) => void): PortfolioData {
  const data = structuredClone(marked) as unknown as PortfolioData;
  data.theme = { name: theme };
  data.siteType = kind;
  change?.(data);
  return data;
}

async function draw(theme: string, kind: (typeof KINDS)[number], marks: boolean, data = dataFor(theme, kind)): Promise<string> {
  const Page = ((await pages[`../../app/themes/${theme}/${kind}.tsx`]()) as { default: Page }).default;
  setMarks(marks);
  try {
    return renderToStaticMarkup(<Page data={data} />);
  } finally {
    setMarks(false);
  }
}

afterEach(() => setMarks(false));

function parse(html: string): HTMLElement {
  const root = document.createElement('div');
  root.innerHTML = html;
  return root;
}

/** The page as it would be without marks: spans unwrapped, the attributes and the places to add gone. An empty
 *  place (an emptied field) is taken out with whatever was made only to hold it. */
function strip(html: string): string {
  const root = parse(html);
  root.querySelectorAll('[data-add]').forEach((place) => place.remove());
  root.querySelectorAll('span[data-edit]').forEach((span) => {
    if (span.textContent === '') {
      let holder = span.parentElement;
      span.remove();
      while (holder && holder !== root && holder.childNodes.length === 0) {
        const up = holder.parentElement;
        holder.remove();
        holder = up;
      }
    } else {
      span.replaceWith(...Array.from(span.childNodes));
    }
  });
  root.querySelectorAll('*').forEach((element) => {
    for (const name of element.getAttributeNames()) if (name.startsWith('data-')) element.removeAttribute(name);
  });
  root.normalize();
  return root.innerHTML;
}

function plain(html: string): string {
  const root = parse(html);
  root.normalize();
  return root.innerHTML;
}

describe.each(THEMES)('%s', (theme) => {
  describe.each(KINDS)('%s page', (kind) => {
    it('without its marks is the page drawn without marks', async () => {
      const withMarks = await draw(theme, kind, true);
      const without = await draw(theme, kind, false);
      expect(withMarks).toContain('data-edit=');
      expect(strip(withMarks)).toBe(plain(without));
    });

    it('with marks off has no data attribute, whatever the data holds', async () => {
      const html = await draw(theme, kind, false);
      expect(html).not.toMatch(/\sdata-(edit|item|company|with|add|photo)\b/);
    });

    it('has every path once, and in it the text of the data at that place', async () => {
      const root = parse(await draw(theme, kind, true));
      const wanted = textsByPath(dataFor(theme, kind));
      const seen = new Set<string>();
      root.querySelectorAll('[data-edit]').forEach((span) => {
        const place = span.getAttribute('data-edit') as string;
        expect(seen.has(place), `${place} stands twice`).toBe(false);
        seen.add(place);
        expect(wanted.has(place), `${place} is not in the data`).toBe(true);
        const text = span.textContent ?? '';
        const value = wanted.get(place) as string;
        expect([value, formatted(value), value.slice(0, 4)], `${place}`).toContain(text);
      });
      // Typing in a shared heading writes the others: they are paths of the data too.
      root.querySelectorAll('[data-with]').forEach((span) => {
        for (const other of (span.getAttribute('data-with') as string).split(' ')) expect(wanted.has(other)).toBe(true);
      });
    });

    it('has every text of an entry inside the element that says which entry it is', async () => {
      const root = parse(await draw(theme, kind, true));
      root.querySelectorAll('[data-edit]').forEach((span) => {
        const [section, index, field] = (span.getAttribute('data-edit') as string).split('.');
        if (section === 'basics') return;
        // A company's heading belongs to the company, which holds its positions.
        const heading = field === 'company' && span.closest('[data-item]')?.getAttribute('data-item') === section;
        if (heading) expect(span.closest('[data-company]')?.getAttribute('data-company')?.split(' ')).toContain(index);
        else expect(span.closest('[data-item]')?.getAttribute('data-item')).toBe(`${section}.${index}`);
        expect(span.closest(`[data-item="${section}"]`), `${section} has no section`).not.toBeNull();
      });
    });

    it('has every text of the data that it shows inside a mark', async () => {
      const root = parse(await draw(theme, kind, true));
      root.querySelectorAll('[data-edit]').forEach((span) => (span.textContent = '\u0000'));
      const left = root.textContent ?? '';
      const name = marked.profile.fullName;
      for (const [place, value] of textsByPath(dataFor(theme, kind))) {
        // Written outside the marks on purpose: the name in the navigation and the footer, a location.
        if (value === name || place.endsWith('.location') || value.length < 3) continue;
        for (const shown of [value, formatted(value)]) expect(left, `${place} is shown outside its mark`).not.toContain(shown);
      }
    });

    it('draws a field that is there and empty as an empty place, and a missing one not at all', async () => {
      const root = parse(await draw(theme, kind, true));
      if (kind === 'portfolio') {
        // The second certification has an issuer that is there and empty.
        const place = root.querySelector('[data-edit="certifications.1.issuer"]');
        expect(place?.textContent).toBe('');
      }
      expect(root.querySelector('[data-edit="certifications.1.expiration"]')).toBeNull();
      expect(root.querySelector('[data-edit="certifications.1.credential_id"]')).toBeNull();
    });
  });
});

describe('marks on a page', () => {
  it('say where each entry, section and company stands', async () => {
    const root = parse(await draw('onyx', 'portfolio', true));
    expect(Array.from(root.querySelectorAll('[data-item]')).map((e) => e.getAttribute('data-item'))).toEqual(
      expect.arrayContaining([
        'skills', 'skills.0', 'experience', 'experience.0', 'experience.5', 'projects', 'projects.1', 'education',
        'education.1', 'certifications', 'certifications.0', 'publications', 'awards', 'volunteer', 'languages.1',
      ]),
    );
    expect(root.querySelector('[data-item="contact"]')).toBeNull();
    const companies = Array.from(root.querySelectorAll('[data-company]')).map((e) => e.getAttribute('data-company'));
    expect(companies.sort()).toEqual(['0 2', '1', '3 4 5']);
    // A heading over several positions says which other places the same typing writes.
    expect(root.querySelector('[data-edit="experience.0.company"]')?.getAttribute('data-with')).toBe('experience.2.company');
    expect(root.querySelector('[data-edit="experience.3.company"]')?.getAttribute('data-with')).toBeNull();
  });

  it('draw an emptied position as an empty place under its heading, and the one with its own name as that', async () => {
    const root = parse(await draw('onyx', 'portfolio', true));
    expect(root.querySelector('[data-edit="experience.5.company"]')?.textContent).toBe('');
    expect(root.querySelector('[data-edit="experience.4.company"]')?.textContent).toBe('Lantern Atlas (Northern Office)');
  });

  it('give the photo a mark and a section with nothing in it a place to add', async () => {
    const empty = dataFor('coral', 'portfolio', (d) => {
      d.awards = [];
      d.languages = [];
    });
    const root = parse(await draw('coral', 'portfolio', true, empty));
    expect(root.querySelector('img[data-photo]')).not.toBeNull();
    expect(root.querySelector('div[data-add="awards"]')).not.toBeNull();
    expect(root.querySelector('div[data-add="languages"]')).not.toBeNull();
    expect(root.querySelector('[data-add="contact"]')).toBeNull();
    expect(root.querySelector('[data-item="awards"]')).toBeNull();
  });

  // Whoever empties a text has to find it again: its place may move, but never go.
  it.each(KINDS)('keep the place of any text that is emptied (%s)', async (kind) => {
    for (const theme of THEMES) {
      const paths = [...parse(await draw(theme, kind, true)).querySelectorAll('[data-edit]')].map((e) => e.getAttribute('data-edit') as string);
      const gone: string[] = [];
      for (const path of paths) {
        const data = dataFor(theme, kind, (d) => {
          const owners = [d.profile, d.contact, ...(d.workExperienceGroups ?? []).flatMap((g) => [g, ...g.positions]), ...d.projects,
            ...d.education, ...d.skills, ...d.certifications, ...d.publications, ...d.awards, ...d.volunteer, ...d.languages];
          for (const owner of owners as unknown as (Record<string, unknown> & { marks?: { fields: Record<string, string> } })[]) {
            for (const [field, place] of Object.entries(owner.marks?.fields ?? {})) {
              if (place === path) owner[field] = '';
              else if (Array.isArray(owner[field]) && path.startsWith(`${place}.`)) (owner[field] as string[])[Number(path.slice(place.length + 1))] = '';
            }
          }
        });
        const places = [...parse(await draw(theme, kind, true, data)).querySelectorAll('[data-edit]')].filter((e) => e.getAttribute('data-edit') === path);
        if (places.length !== 1) gone.push(`${theme} ${path}: ${places.length}`);
      }
      expect(gone).toEqual([]);
    }
  });

  it('keep what a bare text prints as written', async () => {
    const root = parse(await draw('onyx', 'portfolio', true));
    expect(root.querySelector('[data-edit="education.0.start_date"]')?.textContent).toBe('Sep 2009');
    expect(root.querySelector('[data-edit="experience.0.end_date"]')?.textContent).toBe('Present');
    expect(root.querySelector('[data-edit="education.0.field"]')?.parentElement?.textContent).toBe('BSc in Geography');
  });
});

/** Every text of the data that has a path, by the path: the lines of a list one by one. */
function textsByPath(data: PortfolioData): Map<string, string> {
  const texts = new Map<string, string>();
  const take = (owner: object | undefined) => {
    const marks = (owner as { marks?: { fields: Record<string, string> } } | undefined)?.marks;
    if (!marks) return;
    for (const [field, place] of Object.entries(marks.fields)) {
      const value = (owner as Record<string, unknown>)[field];
      if (Array.isArray(value)) value.forEach((line, i) => texts.set(`${place}.${i}`, String(line)));
      else texts.set(place, typeof value === 'string' ? value : '');
    }
  };
  take(data.profile);
  take(data.contact);
  for (const group of data.workExperienceGroups ?? []) {
    take(group);
    group.positions.forEach(take);
  }
  for (const section of [data.projects, data.education, data.skills, data.certifications, data.publications, data.awards, data.volunteer, data.languages]) {
    section.forEach(take);
  }
  return texts;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** A date as a page prints it (DateRange). */
function formatted(value: string): string {
  const match = /^(\d{4})-(\d{1,2})$/.exec(value);
  return match ? `${MONTHS[Number(match[2]) - 1]} ${match[1]}` : value;
}

describe('the document', () => {
  let dist: string;
  beforeAll(() => {
    // `npm test` needs no build made before: the renderer is built into a folder of its own.
    dist = fs.mkdtempSync(path.join(os.tmpdir(), 'edit-view-'));
    execFileSync(process.execPath, [path.join(ROOT, 'edit-view/build.mjs')], {
      env: { ...process.env, EDIT_VIEW_DIST: dist },
      stdio: 'pipe',
      timeout: 120_000,
    });
  }, 130_000);
  afterAll(() => fs.rmSync(dist, { recursive: true, force: true }));

  const POLICY = "default-src 'none'; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src blob: data:";

  function render(data: unknown, policy = POLICY): { out: string; err: string; status: number | null } {
    const run = spawnSync(process.execPath, [path.join(dist, 'render.mjs')], {
      input: JSON.stringify({ data, policy }),
      encoding: 'utf8',
      timeout: 10_000,
    });
    return { out: run.stdout, err: run.stderr, status: run.status };
  }

  it('begins with the policy and holds no script', () => {
    const { out, err, status } = render(dataFor('serene', 'portfolio'));
    expect(err).toBe('');
    expect(status).toBe(0);
    expect(out.startsWith(`<!doctype html><html lang="en"><head><meta http-equiv="Content-Security-Policy" content="${POLICY}">`)).toBe(true);
    expect(out).toContain('<title>Ilse Fairweather</title>');
    expect(out).not.toMatch(/<script|<link rel="(?!stylesheet)|@import|url\(["']?https?:/i);
    expect(out).toContain('--font-heading:');
  });

  const PAYLOAD = '<script>alert(1)</script>"><img src=x onerror=alert(1)></style><style>';

  /** Every text of the data is the payload; what is not text of a person (the theme, the marks) stays. */
  function poisoned(value: unknown, key = ''): unknown {
    if (typeof value === 'string') return ['theme', 'siteType', 'photo', 'marks'].includes(key) ? value : PAYLOAD;
    if (Array.isArray(value)) return value.map((entry) => poisoned(entry, key));
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, k === 'marks' || k === 'theme' ? v : poisoned(v, k)]));
    }
    return value;
  }

  describe.each(THEMES)('%s', (theme) => {
    it.each(KINDS)('escapes what a person wrote in %s', (kind) => {
      const data = poisoned(dataFor(theme, kind)) as PortfolioData;
      const { out, status } = render(data);
      expect(status).toBe(0);
      // Read the way a browser reads it: the payload is text and attribute values, never an element.
      const doc = new DOMParser().parseFromString(out, 'text/html');
      expect(doc.querySelectorAll('script')).toHaveLength(0);
      expect(doc.querySelectorAll('[onerror]')).toHaveLength(0);
      expect(doc.querySelectorAll('img[src="x"]')).toHaveLength(0);
      // The two style elements are the document's own; the payload's `</style>` closed none.
      expect(doc.querySelectorAll('style')).toHaveLength(2);
      expect(doc.querySelectorAll('body > *')).toHaveLength(1);
      expect(doc.title).toBe(PAYLOAD.trim());
      expect(out).toContain('&lt;script&gt;');
      expect(out).toMatch(/<title>&lt;script&gt;/);
    });
  });

  it('has `</style` in the CSS made harmless', () => {
    const css = fs.readFileSync(path.join(dist, 'site.css'), 'utf8');
    expect(css).not.toMatch(/<\/style/i);
  });

  it('draws the theme asked for, the targeted page for a targeted site, Onyx for anything else', () => {
    const quartz = render(dataFor('QUARTZ', 'targeted')).out;
    expect(quartz).toContain('quartz-theme');
    expect(quartz).toContain('family=Inter:wght@400..700');
    expect(render(dataFor('nonsense', 'portfolio')).out).toContain('onyx-theme');
    expect(render(dataFor('nonsense', 'portfolio')).out).toContain('family=Inter');
  });

  it('fails with the kind and the place of the error, never its words', () => {
    const run = spawnSync(process.execPath, [path.join(dist, 'render.mjs')], { input: '{"data": "SECRET-TEXT"', encoding: 'utf8' });
    expect(run.status).toBe(1);
    expect(run.stdout).toBe('');
    expect(run.stderr.trim().split('\n')).toHaveLength(1);
    expect(run.stderr).toMatch(/^SyntaxError at /);
    expect(run.stderr).not.toContain('SECRET');
    const bad = spawnSync(process.execPath, [path.join(dist, 'render.mjs')], { input: '{"data": {"theme": 5}, "policy": "x"}', encoding: 'utf8' });
    expect(bad.status).toBe(1);
    expect(bad.stdout).toBe('');
  });

  it('has a site.css with no viewport unit and the rules of each theme', () => {
    const css = fs.readFileSync(path.join(dist, 'site.css'), 'utf8');
    postcss.parse(css).walk((node) => {
      if (node.type === 'decl') expect(node.value).not.toMatch(/\d(?:s|d|l)?vh\b/);
      if (node.type === 'atrule') expect(node.params).not.toMatch(/\d(?:s|d|l)?vh\b/);
    });
    // The units are replaced, not dropped: min-h-screen and the coral hero.
    expect(css).toMatch(/\.min-h-screen\s*\{\s*min-height: 800px/);
    expect(css).toMatch(/min-h-\\\[80vh\\\]\s*\{\s*min-height: 640px/);
    // The class keeps its name: the markup says min-h-[80vh].
    expect(css).toContain('.min-h-\\[80vh\\]');
    for (const theme of THEMES) {
      const source = fs.readFileSync(path.join(ROOT, 'app/themes', theme, 'styles/theme.css'), 'utf8');
      for (const selector of new Set(source.match(/^\.[\w-]+(?: \.[\w-]+)*/gm))) expect(css, `${theme}: ${selector}`).toContain(selector);
    }
    expect(css).toContain('.font-heading');
  });
});

describe('fonts', () => {
  /** What themes/<theme>/fonts.ts asks of next/font, read as text: family, weights and the variable it sets. */
  function declared(theme: string): { heading: { family: string; weights?: string[] }; body: { family: string; weights?: string[] } } {
    const source = fs.readFileSync(path.join(ROOT, 'app/themes', theme, 'fonts.ts'), 'utf8');
    const found: Record<string, { family: string; weights?: string[] }> = {};
    for (const match of source.matchAll(/export const \w+ = (\w+)\(\{([\s\S]*?)\}\);/g)) {
      const family = match[1].replace(/_/g, ' ');
      const variable = /variable: '--font-(heading|body)'/.exec(match[2])?.[1] as string;
      const weights = /weight: \[([^\]]*)\]/.exec(match[2])?.[1].split(',').map((w) => w.trim().replace(/'/g, ''));
      found[variable] = weights ? { family, weights } : { family };
    }
    // What a public page makes of Onyx's heading: see edit-view/fonts.ts.
    if (theme === 'onyx' && found.heading.family === 'JetBrains Mono') return { heading: found.body, body: found.body };
    return { heading: found.heading, body: found.body };
  }

  it.each(THEMES)('are those of %s', (theme) => {
    const expected = declared(theme);
    for (const part of ['heading', 'body'] as const) {
      expect(FONTS[theme][part].family).toBe(expected[part].family);
      expect(FONTS[theme][part].weights).toEqual(expected[part].weights);
    }
    const url = stylesheetUrl(FONTS[theme]);
    for (const part of ['heading', 'body'] as const) {
      const face = expected[part];
      expect(url).toContain(`family=${face.family.replace(/ /g, '+')}:wght@${face.weights ? face.weights.join(';') : '400..700'}`);
    }
  });

  it('are there for every theme', () => {
    expect(Object.keys(FONTS).sort()).toEqual([...THEMES].sort());
  });
});

describe('the choice of the page', () => {
  const source = fs.readFileSync(path.join(ROOT, 'app/page.tsx'), 'utf8');
  const components: Record<string, string> = {};
  for (const match of source.matchAll(/import (\w+) from '\.\/themes\/(\w+)\/(portfolio|targeted)';/g)) {
    components[match[1]] = `${match[2]}/${match[3]}`;
  }

  /** What app/page.tsx renders for a theme name and a kind, read from the file. */
  function chosen(theme: string, kind: string): string {
    const body = new RegExp(`case '${theme}':\\s*(?:default:\\s*)?\\{[\\s\\S]*?isTargeted \\? <(\\w+) data=\\{data\\} /> : <(\\w+) data=\\{data\\} />`).exec(source);
    const found = body;
    expect(found, `page.tsx has no case for ${theme}`).not.toBeNull();
    return components[(found as RegExpExecArray)[kind === 'targeted' ? 1 : 2]];
  }

  it('is the same as app/page.tsx makes, for each theme and kind', async () => {
    for (const theme of [...THEMES, 'unknown']) {
      for (const kind of KINDS) {
        const wanted = chosen(theme === 'unknown' ? 'onyx' : theme, kind);
        expect(wanted).toBe(`${theme === 'unknown' ? 'onyx' : theme}/${kind}`);
        const module = (await pages[`../../app/themes/${wanted}.tsx`]()) as { default: Page };
        const asked = theme === 'unknown' ? 'Some Other Theme' : theme.toUpperCase();
        expect(pageFor(dataFor(asked, kind)).Page).toBe(module.default);
      }
    }
  });

  it('draws anything that is not targeted as the portfolio', () => {
    const data = dataFor('jade', 'portfolio') as unknown as { siteType: string };
    data.siteType = 'something else';
    expect(pageFor(data as unknown as PortfolioData).Page).toBe(pageFor(dataFor('jade', 'portfolio')).Page);
  });

  it('does not import what needs Next or a file', () => {
    for (const file of ['edit-view/render.tsx', 'edit-view/choose.ts', 'edit-view/fonts.ts']) {
      const imports = fs.readFileSync(path.join(ROOT, file), 'utf8').match(/^import .*$/gm)?.join('\n') ?? '';
      expect(imports).not.toMatch(/app\/page|loadPortfolioData|next\/|themes\/[^']*fonts/);
    }
  });
});
