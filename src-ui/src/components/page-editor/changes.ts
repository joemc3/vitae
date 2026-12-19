// What an answer changed in a page: the texts that are new or different (they are tinted), and
// what is gone (it is told in words). Pure, and nothing here knows what a resume is: the shape
// says which sections and fields there are.
import type { FieldShape, SectionShape, Shape } from './draft';

export interface Changes {
  /** Paths (`experience.0.bullets.2`) of the texts of `after` that are new or different. */
  paths: string[];
  /** What is gone, in words: `Award: Baker of the Year`, `2 bullets: Baker, Moss & Co`, `Phone`, `Awards`. */
  removed: string[];
}

const MAX_NAME = 60;
const MAX_REMOVED = 6;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const cut = (s: string) => (s.length > MAX_NAME ? `${s.slice(0, MAX_NAME - 1)}…` : s);

const textFields = (fields: Record<string, FieldShape>) => Object.entries(fields).filter(([, f]) => f.kind === 'text');
const linesOf = (v: unknown): string[] => (Array.isArray(v) ? v.map(text).filter(Boolean) : []);

// What an entry says, apart from grouping and flags.
function keyOf(fields: Record<string, FieldShape>, entry: unknown): string {
  const e = isObj(entry) ? entry : {};
  const out: Obj = {};
  for (const [name, f] of Object.entries(fields)) {
    if (f.kind === 'text') out[name] = text(e[name]);
    else if (f.kind === 'lines') out[name] = linesOf(e[name]);
  }
  return JSON.stringify(out);
}

/** The pairs (index in a, index in b) of a longest run of equal keys that keep their order. */
function sameInOrder(a: string[], b: string[]): [number, number][] {
  const n = a.length;
  const m = b.length;
  const len: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) len[i][j] = a[i] === b[j] ? len[i + 1][j + 1] + 1 : Math.max(len[i + 1][j], len[i][j + 1]);
  }
  const out: [number, number][] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push([i++, j++]);
    } else if (len[i + 1][j] >= len[i][j + 1]) i++;
    else j++;
  }
  return out;
}

function nameOf(section: SectionShape, entry: unknown, two: boolean): string {
  const e = isObj(entry) ? entry : {};
  const fields = textFields(section.fields ?? {});
  const first = section.first && section.fields?.[section.first] ? section.first : fields[0]?.[0];
  const names = [first, ...(two ? fields.map(([n]) => n).filter((n) => n !== first).slice(0, 1) : [])];
  return cut(names.map((n) => (n ? text(e[n]) : '')).filter(Boolean).join(', '));
}

function entriesChanges(name: string, section: SectionShape, a: unknown[], b: unknown[], out: Changes) {
  const fields = section.fields ?? {};
  const word = section.item ?? section.label;
  if (b.length === 0) {
    if (a.length > 0) out.removed.push(section.label);
    return;
  }
  const keysA = a.map((e) => keyOf(fields, e));
  const keysB = b.map((e) => keyOf(fields, e));
  const unchanged = sameInOrder(keysA, keysB);
  const doneA = new Set(unchanged.map(([i]) => i));
  const doneB = new Set(unchanged.map(([, j]) => j));

  // The rest is paired by what it says: the first two texts, then the first, then the place.
  const pairs: [number, number][] = [];
  const firstTwo = textFields(fields).slice(0, 2).map(([n]) => n);
  const lower = (e: unknown, n: string) => text((e as Obj)?.[n]).toLowerCase();
  const passes: ((e: unknown, i: number) => string | null)[] = [
    (e) => {
      const parts = firstTwo.map((n) => lower(e, n));
      return firstTwo.length === 2 && parts.some(Boolean) ? JSON.stringify(parts) : null;
    },
    (e) => (firstTwo.length && lower(e, firstTwo[0]) ? lower(e, firstTwo[0]) : null),
    (_e, i) => String(i),
  ];
  // The last pass, by place, pairs only entries that have something in common: a text, a line, or a word of four letters.
  const words = (e: unknown) => new Set((firstTwo.map((n) => text((e as Obj)?.[n])).join(' ').toLowerCase().match(/\p{L}{4,}/gu) ?? []));
  const related = (x: unknown, y: unknown) => {
    const ex = isObj(x) ? x : {};
    const ey = isObj(y) ? y : {};
    for (const [name, f] of Object.entries(fields)) {
      if (f.kind === 'text' && text(ex[name]) && text(ex[name]).toLowerCase() === text(ey[name]).toLowerCase()) return true;
      if (f.kind === 'lines' && linesOf(ex[name]).some((l) => linesOf(ey[name]).includes(l))) return true;
    }
    const wy = words(y);
    return [...words(x)].some((w) => wy.has(w));
  };
  passes.forEach((keyFor, pass) => {
    for (let j = 0; j < b.length; j++) {
      if (doneB.has(j)) continue;
      const kb = keyFor(b[j], j);
      if (kb === null) continue;
      for (let i = 0; i < a.length; i++) {
        if (doneA.has(i) || keyFor(a[i], i) !== kb) continue;
        if (pass === 2 && !related(a[i], b[j])) continue;
        pairs.push([i, j]);
        doneA.add(i);
        doneB.add(j);
        break;
      }
    }
  });

  // A field the page has no place for gives no path: there is nothing to tint or to go to.
  const hidden = (f: FieldShape) => !!section.hidden || !!f.hidden;
  const whole = (j: number) => {
    const e = isObj(b[j]) ? b[j] as Obj : {};
    for (const [field, f] of Object.entries(fields)) {
      if (hidden(f)) continue;
      if (f.kind === 'text' && text(e[field])) out.paths.push(`${name}.${j}.${field}`);
      else if (f.kind === 'lines') linesOf(e[field]).forEach((_, k) => out.paths.push(`${name}.${j}.${field}.${k}`));
    }
  };

  for (const [i, j] of pairs) {
    // The same entry that stands elsewhere now: it counts as a whole.
    if (keysA[i] === keysB[j]) {
      whole(j);
      continue;
    }
    const ea = isObj(a[i]) ? a[i] as Obj : {};
    const eb = isObj(b[j]) ? b[j] as Obj : {};
    for (const [field, f] of Object.entries(fields)) {
      if (f.kind === 'text') {
        const was = text(ea[field]);
        const now = text(eb[field]);
        if (now && now !== was) {
          if (!hidden(f)) out.paths.push(`${name}.${j}.${field}`);
        }
        else if (was && !now) out.removed.push(`${cap(f.label)}: ${nameOf(section, ea, false) || word}`);
      } else if (f.kind === 'lines') {
        const la = linesOf(ea[field]);
        const lb = linesOf(eb[field]);
        const same = sameInOrder(la, lb);
        const kept = new Set(same.map(([, k]) => k));
        lb.forEach((_, k) => {
          if (!kept.has(k) && !hidden(f)) out.paths.push(`${name}.${j}.${field}.${k}`);
        });
        if (lb.length < la.length) {
          const n = la.length - lb.length;
          const item = f.item ?? 'line';
          out.removed.push(`${n} ${item}${n === 1 ? '' : 's'}: ${nameOf(section, ea, true) || word}`);
        }
      }
    }
  }
  for (let j = 0; j < b.length; j++) if (!doneB.has(j)) whole(j);
  for (let i = 0; i < a.length; i++) if (!doneA.has(i)) out.removed.push(`${word}: ${nameOf(section, a[i], true)}`.replace(/: $/, ''));
}

export function changesBetween(shape: Shape, before: unknown, after: unknown): Changes {
  const out: Changes = { paths: [], removed: [] };
  const ra = isObj(before) ? before : {};
  const rb = isObj(after) ? after : {};
  for (const [name, section] of Object.entries(shape.sections)) {
    const a = ra[name];
    const b = rb[name];
    if (section.kind === 'text') {
      if (text(b) && text(b) !== text(a)) {
        if (!section.hidden) out.paths.push(name);
      }
      else if (text(a) && !text(b)) out.removed.push(section.label);
    } else if (section.kind === 'entry') {
      const ea = isObj(a) ? a : {};
      const eb = isObj(b) ? b : {};
      const present = Object.entries(section.fields ?? {}).some(([n, f]) => f.kind === 'text' && text(eb[n]));
      const was = Object.entries(section.fields ?? {}).some(([n, f]) => f.kind === 'text' && text(ea[n]));
      if (!present && was) {
        out.removed.push(section.label);
        continue;
      }
      for (const [field, f] of Object.entries(section.fields ?? {})) {
        if (f.kind !== 'text') continue;
        if (text(eb[field]) && text(eb[field]) !== text(ea[field])) {
          if (!section.hidden && !f.hidden) out.paths.push(`${name}.${field}`);
        }
        else if (text(ea[field]) && !text(eb[field])) out.removed.push(cap(f.label));
      }
    } else {
      entriesChanges(name, section, Array.isArray(a) ? a : [], Array.isArray(b) ? b : [], out);
    }
  }
  if (out.removed.length > MAX_REMOVED) {
    const more = out.removed.length - MAX_REMOVED;
    out.removed = [...out.removed.slice(0, MAX_REMOVED), `and ${more} more`];
  }
  return out;
}
