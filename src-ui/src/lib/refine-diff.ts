// The comparison behind a proposal (and behind "Put back"): what is added, removed, changed or
// moved, word by word where text changed. Pure functions; nothing here reads the page.
//
// What is compared is what the server compares (`section_rules._is_empty`): a missing value,
// null, false, a blank string, an empty list and an empty object are all "empty" and equal, and
// empty items inside a list are dropped. Everything else is a difference, unknown fields
// included, so that nothing Accept would change is missing from what is shown.
import { SECTIONS } from '@/components/profile/section-defs';
import { shownFields, type AnySection, type Entry, type FieldSpec } from '@/components/profile/form-model';
import { dateRange } from '@/components/profile/format';
import type { ProfileData } from '@/types/api';

// ---------------------------------------------------------------- equality

/** The value with blanks and empty lists as null, keys in order: two equal values print alike. */
export function norm(v: unknown): unknown {
  if (v == null || v === false) return null;
  if (typeof v === 'string') return v.trim() === '' ? null : v;
  if (Array.isArray(v)) {
    const items = v.map(norm).filter((x) => x !== null);
    return items.length === 0 ? null : items;
  }
  if (typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v as object).sort()) {
      const n = norm((v as Record<string, unknown>)[k]);
      if (n !== null) out[k] = n;
    }
    return Object.keys(out).length === 0 ? null : out;
  }
  return v;
}

const signature = (v: unknown) => JSON.stringify(norm(v)) ?? 'null';
export const sameValue = (a: unknown, b: unknown) => signature(a) === signature(b);

// ---------------------------------------------------------------- sequences

type Op<T> = { kind: 'same' | 'del' | 'ins'; value: T };

// Beyond this many changed items a sequence is shown as replaced as a whole: the answer stays
// quick on a long text that was rewritten all through.
const MAX_EDITS = 1000;

// Myers' O(ND) difference of two sequences, after the common start and end are taken off.
function myers(x: string[], y: string[]): { kind: 'same' | 'del' | 'ins'; at: number }[] | null {
  const n = x.length;
  const m = y.length;
  const limit = Math.min(n + m, MAX_EDITS);
  const off = limit + 1;
  const v = new Int32Array(2 * limit + 3);
  const trace: Int32Array[] = [];
  for (let d = 0; d <= limit; d++) {
    trace.push(v.slice(off - d, off + d + 1));
    for (let k = -d; k <= d; k += 2) {
      let px: number;
      if (k === -d || (k !== d && v[off + k - 1] < v[off + k + 1])) px = v[off + k + 1];
      else px = v[off + k - 1] + 1;
      let py = px - k;
      while (px < n && py < m && x[px] === y[py]) {
        px++;
        py++;
      }
      v[off + k] = px;
      if (px >= n && py >= m) return backtrack(trace, n, m);
    }
  }
  return null;
}

function backtrack(trace: Int32Array[], n: number, m: number) {
  const ops: { kind: 'same' | 'del' | 'ins'; at: number }[] = [];
  let x = n;
  let y = m;
  for (let d = trace.length - 1; d >= 0; d--) {
    const at = (k: number) => trace[d][k + d];
    const k = x - y;
    let prevX = 0;
    let prevY = 0;
    let prevK = 0;
    if (d > 0) {
      prevK = k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1;
      prevX = at(prevK);
      prevY = prevX - prevK;
    }
    while (x > prevX && y > prevY) {
      x--;
      y--;
      ops.push({ kind: 'same', at: x });
    }
    if (d > 0) {
      if (x === prevX) {
        y--;
        ops.push({ kind: 'ins', at: y });
      } else {
        x--;
        ops.push({ kind: 'del', at: x });
      }
    }
  }
  return ops.reverse();
}

/** What turns `a` into `b`: items kept, taken out of `a` (del) and put in from `b` (ins). */
export function diffSeq(a: string[], b: string[]): Op<string>[] {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const out: Op<string>[] = a.slice(0, start).map((value) => ({ kind: 'same', value }));
  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);
  const found = midA.length && midB.length ? myers(midA, midB) : null;
  if (found) {
    for (const op of found) {
      out.push(op.kind === 'ins' ? { kind: 'ins', value: midB[op.at] } : { kind: op.kind, value: midA[op.at] });
    }
  } else {
    for (const value of midA) out.push({ kind: 'del', value });
    for (const value of midB) out.push({ kind: 'ins', value });
  }
  for (const value of a.slice(endA)) out.push({ kind: 'same', value });
  return out;
}

// ---------------------------------------------------------------- words

export interface Seg {
  kind: 'same' | 'del' | 'ins';
  text: string;
}

const TOKEN = /\s+|\S+/g;
const blank = (s: string) => s.trim() === '';

/**
 * `a` against `b`, word by word. Text on the left side is the `same` and `del` parts in order,
 * on the right side the `same` and `ins` parts. A change is a `del` then an `ins`; a space that
 * lies between two changes goes into both, so that "old words" reads against "new words".
 */
export function diffWords(a: string, b: string): Seg[] {
  const ops = diffSeq(a.match(TOKEN) ?? [], b.match(TOKEN) ?? []);
  type Block = { same: string } | { del: string; ins: string };
  const blocks: Block[] = [];
  for (const op of ops) {
    const last = blocks[blocks.length - 1];
    if (op.kind === 'same') {
      if (last && 'same' in last) last.same += op.value;
      else blocks.push({ same: op.value });
    } else {
      let change = last && 'del' in last ? last : null;
      if (!change) {
        change = { del: '', ins: '' };
        blocks.push(change);
      }
      if (op.kind === 'del') change.del += op.value;
      else change.ins += op.value;
    }
  }
  const merged: Block[] = [];
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];
    const before = merged[merged.length - 1];
    const after = blocks[i + 1];
    if ('same' in block && blank(block.same) && before && 'del' in before && after && 'del' in after) {
      before.del += block.same;
      before.ins += block.same;
    } else if ('del' in block && before && 'del' in before) {
      before.del += block.del;
      before.ins += block.ins;
    } else {
      merged.push({ ...block });
    }
  }
  const segs: Seg[] = [];
  for (const block of merged) {
    if ('same' in block) segs.push({ kind: 'same', text: block.same });
    else {
      if (block.del) segs.push({ kind: 'del', text: block.del });
      if (block.ins) segs.push({ kind: 'ins', text: block.ins });
    }
  }
  return segs;
}

const wordsOf = (s: string) => new Set((s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []));

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 && b.size === 0) return 1;
  let both = 0;
  for (const w of a) if (b.has(w)) both++;
  return both / (a.size + b.size - both);
}

// ---------------------------------------------------------------- lists of lines

export interface LineChange {
  kind: 'same' | 'del' | 'ins' | 'change';
  old?: string;
  new?: string;
  /** For `change`: the words of both. */
  segs?: Seg[];
}

/** A list of short texts (highlights, skills): items kept, removed, added, or reworded. */
export function diffLines(a: string[], b: string[]): LineChange[] {
  const ops = diffSeq(a, b);
  const out: LineChange[] = [];
  for (let i = 0; i < ops.length; ) {
    if (ops[i].kind === 'same') {
      out.push({ kind: 'same', old: ops[i].value, new: ops[i].value });
      i++;
      continue;
    }
    const dels: string[] = [];
    const inss: string[] = [];
    while (i < ops.length && ops[i].kind !== 'same') {
      (ops[i].kind === 'del' ? dels : inss).push(ops[i].value);
      i++;
    }
    // Lines that are alike are one reworded line; the rest are taken out and put in.
    const left = [...dels];
    const right = [...inss];
    while (left.length && right.length) {
      if (jaccard(wordsOf(left[0]), wordsOf(right[0])) >= 0.4) {
        out.push({ kind: 'change', old: left[0], new: right[0], segs: diffWords(left[0], right[0]) });
        left.shift();
        right.shift();
      } else {
        out.push({ kind: 'del', old: left.shift() });
      }
    }
    for (const old of left) out.push({ kind: 'del', old });
    for (const value of right) out.push({ kind: 'ins', new: value });
  }
  return out;
}

// ---------------------------------------------------------------- fields

export interface FieldChange {
  field: string;
  label: string;
  type: 'text' | 'lines' | 'bool' | 'group' | 'other';
  /** The values as they are in the two profiles. */
  old: unknown;
  new: unknown;
  /** text: the words of both. */
  words?: Seg[];
  /** lines: the lines of both. */
  lines?: LineChange[];
  /** group: what to say. */
  sentence?: string;
}

const isStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');
const asText = (v: unknown) => (typeof v === 'string' ? v : '');
const asLines = (v: unknown) => (Array.isArray(v) ? v.map(String).filter((s) => s.trim() !== '') : []);

/** What an unknown field is called: `credential_id` is "Credential id". */
function nameOfField(field: string) {
  const s = field.replace(/_/g, ' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function compareField(field: string, spec: FieldSpec | null | undefined, a: unknown, b: unknown): FieldChange | null {
  if (sameValue(a, b)) return null;
  const label = spec?.label ?? nameOfField(field);
  const base = { field, label, old: a, new: b };
  if (field === 'employer_group') {
    const was = norm(a) !== null;
    const now = norm(b) !== null;
    const sentence = !now
      ? 'The grouping you set by hand is removed.'
      : was
        ? 'The grouping you set by hand changes.'
        : 'A grouping is set by hand.';
    return { ...base, type: 'group', sentence };
  }
  const textual = (v: unknown) => v == null || typeof v === 'string';
  const listed = (v: unknown) => v == null || isStrings(v);
  const kind = spec?.kind;
  if ((kind === 'text' || kind === 'multiline' || !spec) && textual(a) && textual(b)) {
    return { ...base, type: 'text', words: diffWords(asText(a), asText(b)) };
  }
  if ((kind === 'lines' || !spec) && listed(a) && listed(b) && (a != null || b != null)) {
    return { ...base, type: 'lines', lines: diffLines(asLines(a), asLines(b)) };
  }
  if ((kind === 'bool' || !spec) && (a == null || typeof a === 'boolean') && (b == null || typeof b === 'boolean')) {
    return { ...base, type: 'bool' };
  }
  return { ...base, type: 'other' };
}

/** Every field that differs, in the order of the form, then the fields the app does not know. */
export function fieldChanges(def: Pick<AnySection, 'key' | 'fields'>, a: Entry, b: Entry): FieldChange[] {
  const known = Object.keys(def.fields);
  const unknown = [...new Set([...Object.keys(a), ...Object.keys(b)])]
    .filter((k) => !known.includes(k))
    // A photo address is never compared: it is not the AI's to change, and not published.
    .filter((k) => !(def.key === 'basics' && k === 'photo'))
    .sort();
  const specs = Object.fromEntries(shownFields(def as AnySection));
  const out: FieldChange[] = [];
  for (const field of [...known, ...unknown]) {
    const change = compareField(field, specs[field], a[field], b[field]);
    if (change) out.push(change);
  }
  return out;
}

// ---------------------------------------------------------------- pairing entries

const NAMED_BY: Record<string, string[]> = {
  skills: ['category'],
  experience: ['company', 'title'],
  education: ['institution', 'degree'],
  projects: ['name'],
  certifications: ['name'],
  publications: ['title'],
  awards: ['title'],
  volunteer: ['organization', 'role'],
  languages: ['language'],
};
const STARTS = ['start_date', 'date_obtained', 'date'];

const flat = (v: unknown) => (typeof v === 'string' ? v : '').trim().replace(/\s+/g, ' ').toLowerCase();
function nameOf(section: string, e: Entry): string {
  const parts = (NAMED_BY[section] ?? []).map((f) => flat(e[f]));
  return parts.every((p) => p === '') ? '' : parts.join('|');
}
function startOf(e: Entry): string {
  for (const f of STARTS) if (flat(e[f])) return flat(e[f]);
  return '';
}
function wordsOfEntry(e: Entry): Set<string> {
  const words = new Set<string>();
  const add = (v: unknown) => {
    if (typeof v === 'string') for (const w of wordsOf(v)) words.add(w);
    else if (Array.isArray(v)) v.forEach(add);
  };
  Object.entries(e).forEach(([k, v]) => k !== 'employer_group' && add(v));
  return words;
}

const LIKE = 0.34;
const LIKENESS_CELLS = 40_000;

/**
 * For each entry of `news`, the index of the entry of `olds` it is, or -1. First what is equal,
 * then what is named alike (and starts alike), then what reads alike, then what stands in the
 * same place when the lists are as long as one another. Every old entry is used once.
 */
export function pairEntries(section: string, olds: Entry[], news: Entry[]): number[] {
  const of: number[] = news.map(() => -1);
  const taken = olds.map(() => false);
  const take = (j: number, i: number) => {
    of[j] = i;
    taken[i] = true;
  };
  const free = () => news.map((_, j) => j).filter((j) => of[j] < 0);

  const oldSigs = olds.map(signature);
  for (const j of free()) {
    const sig = signature(news[j]);
    const i = oldSigs.findIndex((s, k) => !taken[k] && s === sig);
    if (i >= 0) take(j, i);
  }

  const names = olds.map((e) => nameOf(section, e));
  for (const withStart of [true, false]) {
    for (const j of free()) {
      const name = nameOf(section, news[j]);
      if (!name) continue;
      const start = startOf(news[j]);
      const i = olds.findIndex((e, k) => !taken[k] && names[k] === name && (!withStart || startOf(e) === start));
      if (i >= 0) take(j, i);
    }
  }

  const left = free();
  const spare = olds.map((_, i) => i).filter((i) => !taken[i]);
  if (left.length && spare.length && left.length * spare.length <= LIKENESS_CELLS) {
    const oldWords = new Map(spare.map((i) => [i, wordsOfEntry(olds[i])]));
    const scored: { j: number; i: number; score: number }[] = [];
    for (const j of left) {
      const w = wordsOfEntry(news[j]);
      for (const i of spare) {
        const score = jaccard(w, oldWords.get(i)!);
        if (score >= LIKE) scored.push({ j, i, score });
      }
    }
    // Best first; on a tie, the earlier entries.
    scored.sort((p, q) => q.score - p.score || p.j - q.j || p.i - q.i);
    for (const { j, i } of scored) if (of[j] < 0 && !taken[i]) take(j, i);
  }

  if (olds.length === news.length) {
    for (const j of free()) if (!taken[j]) take(j, j);
  }
  return of;
}

/** Which of these (an old index for each, in the new order) keep their order; the rest moved. */
function stayingPut(oldIndexes: number[]): boolean[] {
  const n = oldIndexes.length;
  const length = new Array<number>(n).fill(1);
  const before = new Array<number>(n).fill(-1);
  let best = -1;
  for (let j = 0; j < n; j++) {
    for (let k = 0; k < j; k++) {
      if (oldIndexes[k] < oldIndexes[j] && length[k] + 1 > length[j]) {
        length[j] = length[k] + 1;
        before[j] = k;
      }
    }
    if (best < 0 || length[j] > length[best]) best = j;
  }
  const stays = new Array<boolean>(n).fill(false);
  for (let j = best; j >= 0; j = before[j]) stays[j] = true;
  return stays;
}

// ---------------------------------------------------------------- sections

/**
 * What tells an entry from another of the same name: its dates, or (when it has none, or they
 * are alike) its place in the list it stands in: `now` is the profile as it is, `other` the list
 * it is compared with.
 */
export type Ident = { dates: string } | { place: number; in: 'now' | 'other' };

export interface Pair {
  /** Index in the proposed list. */
  newIndex: number;
  /** Index in the list now; null: added. */
  oldIndex: number | null;
  kind: 'same' | 'added' | 'changed' | 'moved';
  /** It stands somewhere else than before (a changed entry can have moved too). */
  moved: boolean;
  old: Entry | null;
  entry: Entry;
  /** Set where another entry of the section has the same name. */
  ident: Ident | null;
  /** changed: the fields that differ. added: every field the entry has. */
  changes: FieldChange[];
}

export interface Removed {
  oldIndex: number;
  entry: Entry;
  /** Set where another entry of the section has the same name. */
  ident: Ident | null;
  /** Every field the entry has, as removed. */
  changes: FieldChange[];
}

export interface SectionDiff {
  key: string;
  title: string;
  /** "position", "skill group" */
  noun: string;
  kind: 'object' | 'list';
  /** The entry's name, for buttons and headings. */
  label: (entry: Entry) => string;
  /** object (basics): its fields that differ. */
  changes: FieldChange[];
  /** list: every proposed entry, in the order proposed. */
  pairs: Pair[];
  /** list: how many entries the proposed list has. */
  total: number;
  /** list: entries that are not in the proposed list. */
  removed: Removed[];
  /** list: entries that are the same and stand where they stood. */
  unchanged: number;
  changed: boolean;
}

const entryList = (v: unknown): Entry[] =>
  Array.isArray(v) ? v.map((e) => (e && typeof e === 'object' && !Array.isArray(e) ? (e as Entry) : {})) : [];
const entryOf = (v: unknown): Entry => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Entry) : {});

function defOf(key: string, proposed: unknown): Pick<AnySection, 'key' | 'title' | 'noun' | 'kind' | 'fields' | 'label'> {
  const known = SECTIONS.find((s) => s.key === key);
  if (known) return known;
  return {
    key: key as AnySection['key'],
    title: nameOfField(key),
    noun: 'entry',
    kind: Array.isArray(proposed) ? 'list' : 'object',
    fields: {},
    label: () => 'entry',
  };
}

/** The dates of an entry, as the section shows them. */
function datesOf(e: Entry): string {
  const range = dateRange(asText(e.start_date), asText(e.end_date), e.current === true);
  return range || asText(e.date_obtained) || asText(e.date);
}

/**
 * Where two entries of a section have the same name, every row of that name says which one it
 * is: by its dates when they all differ, else by its place in the list. An entry is told by the
 * list it stands in now; one that is added, by the proposal.
 */
function tellApart(label: (e: Entry) => string, olds: Entry[], news: Entry[], pairs: Pair[], removed: Removed[]) {
  const count = (list: Entry[]) => {
    const n = new Map<string, number>();
    for (const e of list) n.set(label(e), (n.get(label(e)) ?? 0) + 1);
    return n;
  };
  const twins = new Set<string>();
  for (const list of [olds, news]) for (const [name, n] of count(list)) if (n > 1) twins.add(name);
  if (twins.size === 0) return;
  // Everything that has to be told apart: each entry now, and each one only the proposal has.
  const who: { name: string; entry: Entry; place: number; in: 'now' | 'other'; set: (i: Ident) => void }[] = [];
  const byOld = new Map<number, (i: Ident) => void>();
  for (const p of pairs) if (p.oldIndex !== null) byOld.set(p.oldIndex, (i) => (p.ident = i));
  for (const r of removed) byOld.set(r.oldIndex, (i) => (r.ident = i));
  olds.forEach((entry, k) => who.push({ name: label(entry), entry, place: k + 1, in: 'now', set: byOld.get(k) ?? (() => {}) }));
  for (const p of pairs) if (p.oldIndex === null) who.push({ name: label(p.entry), entry: p.entry, place: p.newIndex + 1, in: 'other', set: (i) => (p.ident = i) });
  for (const name of twins) {
    const group = who.filter((w) => w.name === name);
    const dates = group.map((w) => datesOf(w.entry));
    const byDates = dates.every((d) => d !== '') && new Set(dates).size === dates.length;
    group.forEach((w, n) => w.set(byDates ? { dates: dates[n] } : { place: w.place, in: w.in }));
  }
}

/** The sentence for a company renamed in a position that stays grouped by hand with another. */
function stillGrouped(def: Pick<AnySection, 'key'>, was: Entry, now: Entry, news: Entry[], at: number): FieldChange | null {
  if (def.key !== 'experience' || norm(was.employer_group) === null || !sameValue(was.employer_group, now.employer_group)) return null;
  if (!news.some((e, k) => k !== at && sameValue(e.employer_group, now.employer_group))) return null;
  return {
    field: 'employer_group',
    label: 'Grouping',
    type: 'group',
    old: was.employer_group,
    new: now.employer_group,
    sentence: 'It stays grouped by hand with other positions.',
  };
}

/** One section as it is now against as it would be. */
export function diffSection(key: string, now: unknown, proposed: unknown): SectionDiff {
  const def = defOf(key, proposed);
  const head = { key, title: def.title, noun: def.noun, kind: def.kind, label: def.label as (e: Entry) => string };
  if (def.kind === 'object') {
    const changes = fieldChanges(def, entryOf(now), entryOf(proposed));
    return { ...head, changes, pairs: [], total: 0, removed: [], unchanged: 0, changed: changes.length > 0 };
  }
  const olds = entryList(now);
  const news = entryList(proposed);
  const of = pairEntries(key, olds, news);
  const kept = of.map((i, j) => ({ i, j })).filter((p) => p.i >= 0);
  const stays = stayingPut(kept.map((p) => p.i));
  const movedAt = new Map(kept.map((p, n) => [p.j, !stays[n]]));
  const pairs: Pair[] = news.map((entry, j) => {
    const i = of[j];
    if (i < 0) return { newIndex: j, oldIndex: null, kind: 'added', moved: false, old: null, entry, ident: null, changes: fieldChanges(def, {}, entry) };
    const changes = fieldChanges(def, olds[i], entry);
    const grouped = stillGrouped(def, olds[i], entry, news, j);
    if (grouped && changes.some((c) => c.field === 'company')) changes.push(grouped);
    const moved = movedAt.get(j) === true;
    const kind = changes.length ? 'changed' : moved ? 'moved' : 'same';
    return { newIndex: j, oldIndex: i, kind, moved, old: olds[i], entry, ident: null, changes };
  });
  const used = new Set(of.filter((i) => i >= 0));
  const removed = olds
    .map((entry, oldIndex) => ({ oldIndex, entry, ident: null, changes: fieldChanges(def, entry, {}) }))
    .filter((r) => !used.has(r.oldIndex));
  const unchanged = pairs.filter((p) => p.kind === 'same').length;
  const changed = removed.length > 0 || pairs.some((p) => p.kind !== 'same');
  tellApart(head.label, olds, news, pairs, removed);
  return { ...head, changes: [], pairs, total: news.length, removed, unchanged, changed };
}

export interface Row {
  type: 'added' | 'removed' | 'changed' | 'moved';
  pair?: Pair;
  removed?: Removed;
}

/** What to show for a list section, in order: a removed entry stands after the one that stood before it. */
export function rowsOf(diff: SectionDiff): Row[] {
  const rows: Row[] = [];
  const after = new Map<number, Removed[]>(); // new index of the kept entry before it (-1: first)
  const newIndexOfOld = new Map<number, number>();
  for (const p of diff.pairs) if (p.oldIndex !== null) newIndexOfOld.set(p.oldIndex, p.newIndex);
  for (const r of diff.removed) {
    let anchor = -1;
    for (let i = r.oldIndex - 1; i >= 0; i--) {
      const at = newIndexOfOld.get(i);
      if (at !== undefined) {
        anchor = at;
        break;
      }
    }
    after.set(anchor, [...(after.get(anchor) ?? []), r]);
  }
  const removedRows = (anchor: number) => {
    for (const removed of after.get(anchor) ?? []) rows.push({ type: 'removed', removed });
  };
  removedRows(-1);
  for (const pair of diff.pairs) {
    if (pair.kind !== 'same') rows.push({ type: pair.kind, pair });
    removedRows(pair.newIndex);
  }
  return rows;
}

export interface ProfileDiff {
  /** Sections that differ, in the order of the page. */
  sections: SectionDiff[];
  /** Titles of the sections that do not. */
  unchanged: string[];
}

/** `sections` are whole sections, by name; what is not named stays as it is. */
export function diffProfile(now: ProfileData | null | undefined, sections: Record<string, unknown>): ProfileDiff {
  const out: SectionDiff[] = [];
  const unchanged: string[] = [];
  const order = [...SECTIONS.map((s) => s.key as string), ...Object.keys(sections).filter((k) => !SECTIONS.some((s) => s.key === k))];
  for (const key of order) {
    const title = defOf(key, sections[key]).title;
    if (!(key in sections)) {
      unchanged.push(title);
      continue;
    }
    const diff = diffSection(key, (now as Record<string, unknown> | null | undefined)?.[key], sections[key]);
    if (diff.changed) out.push(diff);
    else unchanged.push(title);
  }
  return { sections: out, unchanged };
}

// ---------------------------------------------------------------- rebuilding (for the tests)

function apply(entry: Entry, changes: FieldChange[]): Entry {
  const out = { ...entry };
  for (const c of changes) {
    if (c.new === undefined) delete out[c.field];
    else out[c.field] = c.new;
  }
  return out;
}

/** The proposed section, made from the section as it is now and nothing but what the comparison shows. */
export function rebuild(diff: SectionDiff, now: unknown): unknown {
  if (diff.kind === 'object') return apply(entryOf(now), diff.changes);
  const olds = entryList(now);
  return diff.pairs.map((p) => (p.oldIndex === null ? p.entry : apply(olds[p.oldIndex], p.changes)));
}
