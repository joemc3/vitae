import fs from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { PortfolioData } from '@/types/portfolio';
import { setMarks } from '@/lib/mark';
import { pageFor } from './choose';
import { FONTS, stylesheetUrl, variablesCss } from './fonts';

/**
 * Draws a site's page as one HTML document, with the marks the admin app edits by. No
 * `next build`: the themes are server components with no hooks, so React's own renderer
 * gives their markup. Called as `node render.mjs` with `{data, policy}` on stdin.
 *
 * It must not import `app/page.tsx` (next/font, a file read), the fonts files of the themes or
 * `loadPortfolioData`. The choice of the page is that of `app/page.tsx`; a test compares them.
 */
function escapeText(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// For a double-quoted attribute: an apostrophe needs nothing, and the policy stays as it was written.
function escapeAttribute(text: string): string {
  return escapeText(text).replace(/"/g, '&quot;');
}

/** CSS goes inside a `<style>`, where `</style` would end the element whatever it is in. */
function guardStyle(css: string): string {
  return css.replace(/<\/(style)/gi, '<\\/$1');
}

function document(input: { data: PortfolioData; policy: string }, css: string): string {
  setMarks(true);
  const { theme, Page } = pageFor(input.data);
  const body = renderToStaticMarkup(<Page data={input.data} />);
  const fonts = FONTS[theme];
  const name = typeof input.data.profile?.fullName === 'string' ? input.data.profile.fullName.trim() : '';
  return (
    '<!doctype html><html lang="en"><head>' +
    `<meta http-equiv="Content-Security-Policy" content="${escapeAttribute(input.policy)}">` +
    '<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
    `<title>${escapeText(name || 'Professional Portfolio')}</title>` +
    `<link rel="stylesheet" href="${escapeAttribute(stylesheetUrl(fonts))}">` +
    `<style>${guardStyle(css)}</style>` +
    `<style>${guardStyle(variablesCss(fonts))}</style>` +
    `</head><body>${body}</body></html>`
  );
}

/** What went wrong without what it said: an error's message may quote the person's text. */
function whereItWent(error: unknown): string {
  const kind = error instanceof Error ? error.constructor.name : typeof error;
  const frame = error instanceof Error ? /\bat .*?([^/\\\s(]+:\d+:\d+)\)?\s*$/m.exec(String(error.stack).split('\n').slice(1).join('\n')) : null;
  return `${kind} at ${frame ? frame[1] : 'unknown place'}`;
}

try {
  const input = JSON.parse(fs.readFileSync(0, 'utf8'));
  const css = fs.readFileSync(new URL('./site.css', import.meta.url), 'utf8');
  process.stdout.write(document(input, css));
} catch (error) {
  process.stderr.write(`${whereItWent(error)}\n`);
  process.exitCode = 1;
}
