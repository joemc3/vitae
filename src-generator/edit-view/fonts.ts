/**
 * The fonts of each theme, for the editing view. `next/font/google` does not run outside
 * Next, so the view's document asks Google's stylesheet for the same families and sets
 * the two variables the themes' Tailwind classes read. A test compares this file with
 * `app/themes/<theme>/fonts.ts`: change one, change the other.
 */
export interface Face {
  family: string;
  /** What `weight` says in the theme's fonts.ts; none for a variable font. */
  weights?: string[];
  /** The family the browser falls back to while the font loads. */
  fallback: 'serif' | 'sans-serif' | 'monospace';
}

export interface ThemeFonts {
  heading: Face;
  body: Face;
}

export const FONTS: Record<string, ThemeFonts> = {
  onyx: {
    // The theme asks for JetBrains Mono, but a public page shows Inter: next/font gives Onyx's
    // body Inter and Quartz's heading Inter one class, so the page with both styles in it sets
    // Onyx's heading to Inter too. The view shows what visitors see. If that is ever put right
    // in the themes, this becomes JetBrains Mono (a test of the API compares with a real build).
    heading: { family: 'Inter', fallback: 'sans-serif' },
    body: { family: 'Inter', fallback: 'sans-serif' },
  },
  coral: {
    heading: { family: 'Poppins', weights: ['400', '600', '700'], fallback: 'sans-serif' },
    body: { family: 'DM Sans', fallback: 'sans-serif' },
  },
  serene: {
    heading: { family: 'Source Serif 4', fallback: 'serif' },
    body: { family: 'Source Sans 3', fallback: 'sans-serif' },
  },
  jade: {
    heading: { family: 'Libre Baskerville', weights: ['400', '700'], fallback: 'serif' },
    body: { family: 'Nunito Sans', fallback: 'sans-serif' },
  },
  quartz: {
    heading: { family: 'Inter', fallback: 'sans-serif' },
    body: { family: 'Inter', fallback: 'sans-serif' },
  },
};

/** A variable font is asked for from regular to bold, which is all the themes use. */
const VARIABLE_RANGE = '400..700';

function axis(face: Face): string {
  return `${face.family.replace(/ /g, '+')}:wght@${face.weights ? face.weights.join(';') : VARIABLE_RANGE}`;
}

/** Google's stylesheet address for a theme (each family once). */
export function stylesheetUrl(theme: ThemeFonts): string {
  const faces = theme.heading.family === theme.body.family ? [theme.heading] : [theme.heading, theme.body];
  return `https://fonts.googleapis.com/css2?${faces.map((face) => `family=${axis(face)}`).join('&')}&display=swap`;
}

/** The CSS that does what the class of next/font's `variable` option does. */
export function variablesCss(theme: ThemeFonts): string {
  return `:root{--font-heading:'${theme.heading.family}',${theme.heading.fallback};--font-body:'${theme.body.family}',${theme.body.fallback}}`;
}
