// Makes edit-view/dist/: render.mjs (all ten theme pages and React in one file, nothing
// external but Node's own modules) and site.css (Tailwind and the themes' CSS in one file).
// Run it from anywhere: `npm run build:view` in src-generator.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import postcss from 'postcss';
import tailwindcss from 'tailwindcss';
import autoprefixer from 'autoprefixer';
import react from '@vitejs/plugin-react';
import { build } from 'vite';

// Whatever the caller's environment says (a test run says `test`), this is the production build of React.
process.env.NODE_ENV = 'production';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// A test builds into a folder of its own, so that it never touches the one the API runs.
const dist = process.env.EDIT_VIEW_DIST ? path.resolve(process.env.EDIT_VIEW_DIST) : path.join(root, 'edit-view', 'dist');
// Tailwind finds the files to scan relative to where it runs.
process.chdir(root);

// The themes import their CSS; it is built into site.css below, not into the script.
const noCssInScript = {
  name: 'no-css-in-script',
  enforce: 'pre',
  resolveId(source) {
    if (source.endsWith('.css')) return '\0empty-css';
    return null;
  },
  load(id) {
    return id === '\0empty-css' ? 'export default {};' : null;
  },
};

fs.rmSync(dist, { recursive: true, force: true });
await build({
  root,
  configFile: false,
  publicDir: false,
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
  logLevel: 'warn',
  mode: 'production',
  plugins: [react(), noCssInScript],
  resolve: { alias: { '@': path.join(root, 'app') } },
  ssr: { noExternal: true, target: 'node' },
  build: {
    ssr: path.join(root, 'edit-view', 'render.tsx'),
    outDir: dist,
    emptyOutDir: false,
    minify: false,
    rollupOptions: { output: { format: 'esm', entryFileNames: 'render.mjs' } },
  },
});

const themes = fs.readdirSync(path.join(root, 'app', 'themes')).sort();
const sources = [
  path.join(root, 'app', 'globals.css'),
  ...themes.map((theme) => path.join(root, 'app', 'themes', theme, 'styles', 'theme.css')).filter((file) => fs.existsSync(file)),
];
const input = sources.map((file) => fs.readFileSync(file, 'utf8')).join('\n');
const result = await postcss([tailwindcss({ config: path.join(root, 'tailwind.config.js') }), autoprefixer]).process(input, {
  from: path.join(root, 'app', 'globals.css'),
});

// The app's frame is as high as its page, so a `vh` (the window's height) would make the
// page push the frame higher and the frame the page, without end. 1vh is 8 px here. Only
// values are rewritten: the class `min-h-[80vh]` keeps its name in the selector.
const VIEWPORT_UNIT = /(\d*\.?\d+)(?:s|d|l)?vh\b/g;
const tree = postcss.parse(result.css);
tree.walkDecls((declaration) => {
  declaration.value = declaration.value.replace(VIEWPORT_UNIT, (_, n) => `${Number(n) * 8}px`);
});
tree.walkAtRules((rule) => {
  rule.params = rule.params.replace(VIEWPORT_UNIT, (_, n) => `${Number(n) * 8}px`);
});
let left = false;
tree.walk((node) => {
  if ((node.type === 'decl' && /\d(?:s|d|l)?vh\b/.test(node.value)) || (node.type === 'atrule' && /\d(?:s|d|l)?vh\b/.test(node.params))) left = true;
});
if (left) throw new Error('A viewport height unit is left in site.css');
const css = tree.toString();
fs.writeFileSync(path.join(dist, 'site.css'), css);
console.log(`${path.relative(root, dist)}: render.mjs ${fs.statSync(path.join(dist, 'render.mjs')).size} bytes, site.css ${css.length} bytes`);
