// A draft of a page's content: what is typed, the steps to undo, and what is stored. Pure: no
// React, and nothing here knows what a resume is. The shape of the content comes in as a
// description (see resume-shape.ts).

export type FieldKind = 'text' | 'lines' | 'flag' | 'group';

export interface FieldShape {
  kind: FieldKind;
  /** Name of the field in words: "company". */
  label: string;
  /** For `lines`: name of one line in words: "bullet". */
  item?: string;
  /**
   * The page has no place for it: it is kept (in what is saved, compared, read from the storage)
   * but never offered under Add, never gone to, never the first text of a new entry.
   */
  hidden?: boolean;
  /** How the server completes what is typed (an address without its scheme): applied after trimming, so that two forms of one value are equal. */
  normalise?: (text: string) => string;
}

export interface SectionShape {
  /** `text`: one text. `entry`: one object. `entries`: a list of objects. */
  kind: 'text' | 'entry' | 'entries';
  label: string;
  fields?: Record<string, FieldShape>;
  /** One entry in words: "Award". */
  item?: string;
  /** The page shows nothing of this section: it is kept, but nothing is added to it or moved in it. */
  hidden?: boolean;
  /** The field that stands first on the page, where that is not the first of `fields`: a new entry puts the cursor there. */
  first?: string;
  /** What a save keeps of a list of entries (already cleaned): an entry that says nothing of its own goes. */
  tidy?: (entries: Record<string, unknown>[]) => Record<string, unknown>[];
  /** Whether a field of an entry has a place on the page (a name shown once for several entries has not). */
  hasPlace?: (content: unknown, index: number, field: string) => boolean;
  /** The text that stands for an entry none of whose texts has a place. */
  headingOf?: (content: unknown, index: number) => string | null;
  /** Entries that the page shows in groups (what the view marks, in which order, what can be done to a group). */
  grouping?: Grouping;
}

/** Where the cursor goes after an operation: a text, and where in it. */
export interface Focus {
  path: string;
  at: number | 'end';
  /** Every place the text is written to when typed (a heading over several positions): the path first. */
  paths?: string[];
}

export interface OpResult {
  state: DraftState;
  focus: Focus | null;
}

export interface Grouping {
  /** The attribute with which the view marks a group: its value holds the indexes of the group's entries. */
  attribute: string;
  /** One group in words: "Company". */
  word: string;
  /** Why the entries inside one group cannot be moved. */
  insideNote: string;
  move: (state: DraftState, groups: number[][], group: number, dir: -1 | 1, cursor?: Focus | null) => OpResult;
  addGroup: (state: DraftState, groups: number[][], group: number) => OpResult;
  addToGroup: (state: DraftState, groups: number[][], entryPath: string) => OpResult;
}

export interface Shape {
  sections: Record<string, SectionShape>;
  /** Leaving this text asks for a new view of the page (it changes grouping, order or wording around it). */
  redraw: (path: string[]) => boolean;
  /** A changed text was left: what else in the content follows from it (the paths are those it was written to). */
  settled?: (content: unknown, paths: string[]) => unknown;
  /** The places a text is also written to when typed in (a heading over several positions), the path itself first. */
  sharedPaths?: (content: unknown, path: string) => string[];
}

export interface Base {
  content: unknown;
  revision: number;
}

export interface DraftState {
  shape: Shape;
  base: Base;
  now: unknown;
  undo: unknown[];
  redo: unknown[];
  /** The content of a save nobody answered: it may be stored or not. Sent again first. */
  unanswered: unknown | null;
  /** What is stored is neither this draft nor what the draft began from. */
  conflict: boolean;
  /** The text the last typing was in (its paths), and when: typing in one text is one step. */
  stepKey: string | null;
  stepTime: number;
}

export const UNDO_LIMIT = 200;
const PAUSE_MS = 1000;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const isIndex = (s: string) => /^\d+$/.test(s);

export function startDraft(shape: Shape, base: Base): DraftState {
  return { shape, base, now: base.content, undo: [], redo: [], unanswered: null, conflict: false, stepKey: null, stepTime: 0 };
}

// --- reading and writing one text -----------------------------------------------------------

/** The text at a path like `experience.0.bullets.2`, or undefined when there is none. */
export function getText(content: unknown, path: string): string | undefined {
  let node: unknown = content;
  for (const part of path.split('.')) {
    if (Array.isArray(node)) node = isIndex(part) ? node[Number(part)] : undefined;
    else if (isObj(node)) node = node[part];
    else return undefined;
  }
  return typeof node === 'string' ? node : undefined;
}

// Whether a text can be written at that path in this content: the shape knows it, and an index
// is not beyond its list. A missing object or field on the way is made.
function writable(shape: Shape, content: unknown, path: string): boolean {
  const parts = path.split('.');
  const section = shape.sections[parts[0]];
  if (!section) return false;
  const root = isObj(content) ? content : {};
  if (section.hidden) return false;
  if (section.kind === 'text') return parts.length === 1;
  if (section.kind === 'entry') return parts.length === 2 && section.fields?.[parts[1]]?.kind === 'text' && !section.fields[parts[1]].hidden;
  // entries
  if (parts.length < 3 || !isIndex(parts[1])) return false;
  const list = root[parts[0]];
  const entry = Array.isArray(list) ? list[Number(parts[1])] : undefined;
  if (!isObj(entry)) return false;
  const field = section.fields?.[parts[2]];
  if (!field || field.hidden) return false;
  if (field.kind === 'text') return parts.length === 3;
  if (field.kind === 'lines') {
    if (parts.length !== 4 || !isIndex(parts[3])) return false;
    const lines = entry[parts[2]];
    return Array.isArray(lines) && Number(parts[3]) < lines.length;
  }
  return false;
}

function setIn(node: unknown, parts: string[], value: string): unknown {
  const [head, ...rest] = parts;
  if (Array.isArray(node)) {
    const copy = node.slice();
    const i = Number(head);
    copy[i] = rest.length ? setIn(node[i], rest, value) : value;
    return copy;
  }
  const obj = isObj(node) ? node : {};
  return { ...obj, [head]: rest.length ? setIn(obj[head], rest, value) : value };
}

/** Adds an undo step, keeping at most `UNDO_LIMIT`. */
export function push(steps: unknown[], content: unknown): unknown[] {
  const next = [...steps, content];
  return next.length > UNDO_LIMIT ? next.slice(next.length - UNDO_LIMIT) : next;
}

/**
 * Writes one text to one or more paths (a heading over several positions writes all of them).
 * A path the shape does not know, or an index beyond its list, is ignored. Typing in one text
 * without a pause of more than a second is one undo step.
 */
export function setText(state: DraftState, paths: string[], text: string, opts: { time: number }): DraftState {
  const valid = paths.filter((p) => writable(state.shape, state.now, p));
  if (valid.length === 0) return state;
  let now = state.now;
  let changed = false;
  for (const path of valid) {
    if (getText(now, path) === text) continue;
    now = setIn(now, path.split('.'), text);
    changed = true;
  }
  if (!changed) return state;
  const key = valid.join('|');
  const continues = state.stepKey === key && opts.time - state.stepTime <= PAUSE_MS && state.undo.length > 0;
  return {
    ...state,
    now,
    undo: continues ? state.undo : push(state.undo, state.now),
    redo: [],
    stepKey: key,
    stepTime: opts.time,
  };
}

/** The cursor left the text: the next typing is a new step. */
export function endStep(state: DraftState): DraftState {
  return state.stepKey === null ? state : { ...state, stepKey: null };
}

/** Replaces whole sections in one step. A null or undefined removes the section. */
export function setSections(state: DraftState, sections: Record<string, unknown>): DraftState {
  const base: Obj = isObj(state.now) ? state.now : {};
  const next: Obj = { ...base };
  for (const [name, value] of Object.entries(sections)) {
    if (!state.shape.sections[name]) continue;
    if (value === null || value === undefined) delete next[name];
    else next[name] = value;
  }
  if (JSON.stringify(next) === JSON.stringify(base)) return state;
  return { ...state, now: next, undo: push(state.undo, state.now), redo: [], stepKey: null };
}

export function undo(state: DraftState): DraftState {
  if (state.undo.length === 0) return state;
  return {
    ...state,
    now: state.undo[state.undo.length - 1],
    undo: state.undo.slice(0, -1),
    redo: [...state.redo, state.now],
    stepKey: null,
  };
}

export function redo(state: DraftState): DraftState {
  if (state.redo.length === 0) return state;
  return {
    ...state,
    now: state.redo[state.redo.length - 1],
    redo: state.redo.slice(0, -1),
    undo: push(state.undo, state.now),
    stepKey: null,
  };
}

// --- what the server would store ------------------------------------------------------------

const cleanText = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

function cleanField(field: FieldShape, v: unknown): unknown {
  const kind = field.kind;
  if (kind === 'lines') {
    const lines = Array.isArray(v) ? v.map(cleanText).filter((t): t is string => t !== undefined) : [];
    return lines.length ? lines : undefined;
  }
  if (kind === 'flag') return v === true ? true : undefined;
  const t = cleanText(v);
  return t !== undefined && field.normalise ? field.normalise(t) : t;
}

function cleanEntry(fields: Record<string, FieldShape>, v: unknown): Obj | undefined {
  if (!isObj(v)) return undefined;
  const out: Obj = {};
  let text = false;
  for (const [name, field] of Object.entries(fields)) {
    const c = cleanField(field, v[name]);
    if (c === undefined) continue;
    out[name] = c;
    if (field.kind === 'text' || field.kind === 'lines') text = true;
  }
  // An entry in which only a group or a flag is left is no entry, as on the server.
  return text ? out : undefined;
}

/** The content as the server keeps it: texts trimmed, blank texts and lines, empty entries and sections gone, unknown fields gone. */
export function cleaned(shape: Shape, content: unknown): Obj {
  const root = isObj(content) ? content : {};
  const out: Obj = {};
  for (const [name, section] of Object.entries(shape.sections)) {
    const v = root[name];
    if (section.kind === 'text') {
      const t = cleanText(v);
      if (t !== undefined) out[name] = t;
    } else if (section.kind === 'entry') {
      const e = cleanEntry(section.fields ?? {}, v);
      if (e) out[name] = e;
    } else {
      const cleanList = Array.isArray(v) ? v.map((e) => cleanEntry(section.fields ?? {}, e)).filter((e): e is Obj => !!e) : [];
      const list = section.tidy ? section.tidy(cleanList) : cleanList;
      if (list.length) out[name] = list;
    }
  }
  return out;
}

export function sameContent(shape: Shape, a: unknown, b: unknown): boolean {
  return a === b || JSON.stringify(cleaned(shape, a)) === JSON.stringify(cleaned(shape, b));
}

/** The same number of entries in every list section and of lines in every `lines` field (missing is 0). */
export function sameStructure(shape: Shape, a: unknown, b: unknown): boolean {
  const ra = isObj(a) ? a : {};
  const rb = isObj(b) ? b : {};
  const len = (v: unknown) => (Array.isArray(v) ? v.length : 0);
  for (const [name, section] of Object.entries(shape.sections)) {
    if (section.kind !== 'entries') continue;
    const la = ra[name];
    const lb = rb[name];
    if (len(la) !== len(lb)) return false;
    for (let i = 0; i < len(la); i++) {
      const ea = (la as unknown[])[i];
      const eb = (lb as unknown[])[i];
      for (const [field, f] of Object.entries(section.fields ?? {})) {
        if (f.kind !== 'lines') continue;
        if (len(isObj(ea) ? ea[field] : undefined) !== len(isObj(eb) ? eb[field] : undefined)) return false;
      }
    }
  }
  return true;
}

export function isDirty(state: DraftState): boolean {
  return !sameContent(state.shape, state.now, state.base.content);
}

/** Typed text, or a save nobody answered, that would be lost. */
export function hasUnsaved(state: DraftState): boolean {
  return isDirty(state) || state.unanswered !== null;
}

// --- does a stored value fit the shape ------------------------------------------------------

function fitsField(field: FieldShape, v: unknown): boolean {
  if (v === undefined) return true;
  if (field.kind === 'lines') return Array.isArray(v) && v.every((t) => typeof t === 'string');
  if (field.kind === 'flag') return typeof v === 'boolean';
  return typeof v === 'string';
}

function fitsEntry(fields: Record<string, FieldShape>, v: unknown): boolean {
  if (!isObj(v)) return false;
  return Object.entries(fields).every(([name, field]) => fitsField(field, v[name]));
}

/** Whether a value is content of this shape: an object whose known sections have the right kinds. */
export function fits(shape: Shape, value: unknown): boolean {
  if (!isObj(value)) return false;
  for (const [name, section] of Object.entries(shape.sections)) {
    const v = value[name];
    if (v === undefined) continue;
    if (section.kind === 'text') {
      if (typeof v !== 'string') return false;
    } else if (section.kind === 'entry') {
      if (!fitsEntry(section.fields ?? {}, v)) return false;
    } else if (!Array.isArray(v) || !v.every((e) => fitsEntry(section.fields ?? {}, e))) return false;
  }
  return true;
}

// --- words for a place ----------------------------------------------------------------------

/** "Experience 1, bullet 3" for `experience.0.bullets.2`; a path it does not know is given back as it is. */
export function labelOf(shape: Shape, path: string): string {
  const parts = path.split('.');
  const section = shape.sections[parts[0]];
  if (!section) return path;
  if (section.kind === 'text') return section.label;
  if (section.kind === 'entry') {
    const field = section.fields?.[parts[1]];
    return field ? `${section.label}, ${field.label}` : section.label;
  }
  if (!isIndex(parts[1] ?? '')) return section.label;
  const where = `${section.label} ${Number(parts[1]) + 1}`;
  const field = section.fields?.[parts[2]];
  if (!field) return where;
  if (field.kind === 'lines' && isIndex(parts[3] ?? '')) return `${where}, ${field.item ?? field.label} ${Number(parts[3]) + 1}`;
  return `${where}, ${field.label}`;
}

/** A 422's `loc` as a path. A leading word that is not a section (`body`, `content`) is dropped. */
export function pathOfLoc(shape: Shape, loc: (string | number)[]): string {
  const parts = loc.map(String);
  while (parts.length > 1 && !shape.sections[parts[0]]) parts.shift();
  return parts.join('.');
}

// --- adding, moving, removing ---------------------------------------------------------------
// Each is one undo step, clears redo, ends the typing step, and says where the cursor goes. An
// operation that does not fit the content changes nothing (the same state comes back).

export type Where =
  | { kind: 'section'; section: string }
  | { kind: 'entry'; section: string; index: number }
  | { kind: 'line'; section: string; index: number; field: string; line: number };

/** What a path of an item is: a section (`awards`), an entry (`awards.1`) or a line (`experience.0.bullets.2`). */
export function locate(shape: Shape, path: string): Where | null {
  const parts = path.split('.');
  const section = shape.sections[parts[0]];
  if (!section) return null;
  if (parts.length === 1) return { kind: 'section', section: parts[0] };
  if (section.kind !== 'entries' || !isIndex(parts[1])) return null;
  const index = Number(parts[1]);
  if (parts.length === 2) return { kind: 'entry', section: parts[0], index };
  if (parts.length === 4 && isIndex(parts[3]) && section.fields?.[parts[2]]?.kind === 'lines') {
    return { kind: 'line', section: parts[0], index, field: parts[2], line: Number(parts[3]) };
  }
  return null;
}

/** The item a text belongs to, to move or remove: its line, else its entry, else its section. */
export function itemOf(shape: Shape, textPath: string): string | null {
  const parts = textPath.split('.');
  const section = shape.sections[parts[0]];
  if (!section) return null;
  if (section.kind === 'entries' && isIndex(parts[1] ?? '')) {
    if (parts.length === 4 && section.fields?.[parts[2]]?.kind === 'lines' && isIndex(parts[3])) return textPath;
    return `${parts[0]}.${parts[1]}`;
  }
  return parts[0];
}

const NONE = (state: DraftState): OpResult => ({ state, focus: null });

function rootOf(now: unknown): Obj {
  return isObj(now) ? now : {};
}

function listAt(now: unknown, section: string): unknown[] | null {
  const v = rootOf(now)[section];
  return Array.isArray(v) ? v : null;
}

function applied(state: DraftState, now: unknown, focus: Focus | null): OpResult {
  if (JSON.stringify(now) === JSON.stringify(state.now)) return { state, focus: null };
  return { state: { ...state, now, undo: push(state.undo, state.now), redo: [], stepKey: null }, focus };
}

/** A new entry: every text field empty, every lines field one empty line. */
export function emptyEntry(shape: Shape, section: string): Obj {
  const out: Obj = {};
  for (const [name, f] of Object.entries(shape.sections[section]?.fields ?? {})) {
    if (f.hidden) continue;
    if (f.kind === 'text') out[name] = '';
    else if (f.kind === 'lines') out[name] = [''];
  }
  return out;
}

/** The first text of an entry that has a place on the page (a field that is there), as a path. */
export function firstTextOf(shape: Shape, now: unknown, base: string): string | null {
  const parts = base.split('.');
  const section = shape.sections[parts[0]];
  if (!section) return null;
  let entry: unknown;
  if (section.kind === 'entry') entry = rootOf(now)[parts[0]];
  else {
    const list = listAt(now, parts[0]);
    entry = list ? list[Number(parts[1])] : undefined;
  }
  if (!isObj(entry)) return null;
  const index = Number(parts[1]);
  for (const [name, f] of Object.entries(section.fields ?? {})) {
    const v = entry[name];
    if (f.hidden) continue;
    if (section.hasPlace && section.kind === 'entries' && !section.hasPlace(now, index, name)) continue;
    if (f.kind === 'text' && typeof v === 'string') return `${base}.${name}`;
    if (f.kind === 'lines' && Array.isArray(v) && v.length > 0) return `${base}.${name}.0`;
  }
  return section.kind === 'entries' ? section.headingOf?.(now, index) ?? null : null;
}

/**
 * Where a text went after undo or redo: the same entry in its new place (found by what it says), else
 * the nearest text. `before` is the content the path belongs to.
 */
export function followText(shape: Shape, before: unknown, after: unknown, path: string): string | null {
  const parts = path.split('.');
  const section = shape.sections[parts[0]];
  if (section?.kind === 'entries' && isIndex(parts[1] ?? '')) {
    const was = listAt(before, parts[0]);
    const now = listAt(after, parts[0]);
    const i = Number(parts[1]);
    if (was && now && i < was.length) {
      const mine = JSON.stringify(was[i]);
      const found = now.map((e, j) => (JSON.stringify(e) === mine ? j : -1)).filter((j) => j >= 0);
      if (found.length) {
        const j = found.reduce((a, b) => (Math.abs(b - i) < Math.abs(a - i) ? b : a));
        const moved = [parts[0], String(j), ...parts.slice(2)].join('.');
        if (getText(after, moved) !== undefined) return moved;
      }
    }
  }
  return nearestText(shape, after, path);
}

// Where the thing at `i` of one list is in another list made from it by adding, removing or moving.
function placeIn(was: unknown[], now: unknown[], i: number): number | null {
  const a = was.map((v) => JSON.stringify(v));
  const b = now.map((v) => JSON.stringify(v));
  if (i >= a.length) return null;
  let top = 0;
  while (top < a.length && top < b.length && a[top] === b[top]) top++;
  if (i < top) return i;
  let end = 0;
  while (end < a.length - top && end < b.length - top && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  if (a.length - 1 - i < end) return b.length - (a.length - i);
  const same = b.flatMap((v, j) => (v === a[i] ? [j] : []));
  if (same.length === 1) return same[0];
  // Changed inside, and the only one that was.
  return same.length === 0 && a.length === b.length && a.length - top - end === 1 ? i : null;
}

/**
 * Where a text of the page that is shown (`shown` is the content it was drawn for) is in the
 * present draft, or null when that is not certain: then nothing may be written for it.
 */
export function placeOf(shape: Shape, shown: unknown, now: unknown, path: string): string | null {
  const text = getText(shown, path);
  const parts = path.split('.');
  const section = shape.sections[parts[0]];
  if (text === undefined || !section) return null;
  if (section.kind === 'entries') {
    const was = listAt(shown, parts[0]);
    const list = listAt(now, parts[0]);
    const i = was && list ? placeIn(was, list, Number(parts[1])) : null;
    if (!was || !list || i === null) return null;
    if (parts.length === 4) {
      const a = (was[Number(parts[1])] as Obj)[parts[2]];
      const b = isObj(list[i]) ? (list[i] as Obj)[parts[2]] : undefined;
      const j = Array.isArray(a) && Array.isArray(b) ? placeIn(a, b, Number(parts[3])) : null;
      if (j === null) return null;
      parts[3] = String(j);
    }
    parts[1] = String(i);
  }
  const found = parts.join('.');
  return getText(now, found) === text ? found : null;
}

/**
 * Where a text of the page shown is in the draft after an answer changed the draft in the same
 * step: the path itself, only when that is certain, else null. An answer may put entries in another
 * order or exchange two lines, and the index then means another text.
 */
export function placeAfterAnswer(shape: Shape, shown: unknown, now: unknown, path: string): string | null {
  const parts = path.split('.');
  const section = shape.sections[parts[0]];
  if (!section) return null;
  if (section.kind !== 'entries') return getText(now, path) !== undefined ? path : null;
  const a = isObj(shown) ? shown[parts[0]] : undefined;
  const b = isObj(now) ? now[parts[0]] : undefined;
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length || parts.length < 3 || !isIndex(parts[1])) return null;
  const i = Number(parts[1]);
  const fields = section.fields ?? {};
  const field = fields[parts[2]];
  if (!field || i >= a.length) return null;
  const names = Object.entries(fields).filter(([, f]) => f.kind === 'text').map(([n]) => n);
  const val = (e: unknown, n: string) => (isObj(e) && typeof e[n] === 'string' ? (e[n] as string).trim() : '');
  const key = (e: unknown) => names.slice(0, 2).map((n) => val(e, n));
  const known = (e: unknown) =>
    JSON.stringify(Object.entries(fields).filter(([, f]) => f.kind === 'text' || f.kind === 'lines').map(([n]) => (isObj(e) ? e[n] ?? null : null)));
  const ka = JSON.stringify(key(a[i]));
  const named = key(a[i]).some(Boolean) && ka === JSON.stringify(key(b[i]));
  const alone = (list: unknown[]) => list.every((e, k) => k === i || JSON.stringify(key(e)) !== ka);
  const kept = key(a[i]).some((t, n) => t !== '' && t === key(b[i])[n]);
  const onlyOne = a.every((e, k) => k === i || known(e) === known(b[k]));
  const sameEntry = (named && alone(a) && alone(b)) || (onlyOne && kept);
  if (!sameEntry) return null;
  if (parts.length === 3) return field.kind === 'text' && getText(now, path) !== undefined ? path : null;
  if (parts.length !== 4 || field.kind !== 'lines' || !isIndex(parts[3])) return null;
  const lines = (e: unknown) => {
    const v = isObj(e) ? e[parts[2]] : undefined;
    return Array.isArray(v) ? v.filter((t): t is string => typeof t === 'string') : [];
  };
  const la = lines(a[i]);
  const lb = lines(b[i]);
  const j = Number(parts[3]);
  if (la.length !== lb.length || j >= la.length) return null;
  if (la[j] === lb[j]) return path;
  return la.every((t, k) => k === j || t === lb[k]) ? path : null;
}


/** Whether a path is a line of a list (a bullet, a skill) that Enter splits and Backspace can remove. */
export function isLinePath(shape: Shape, path: string): boolean {
  return locate(shape, path)?.kind === 'line';
}

function lineParts(shape: Shape, now: unknown, path: string) {
  const w = locate(shape, path);
  if (!w || w.kind !== 'line') return null;
  const list = listAt(now, w.section);
  const entry = list?.[w.index];
  if (!list || !isObj(entry)) return null;
  const lines = entry[w.field];
  if (!Array.isArray(lines) || w.line >= lines.length || typeof lines[w.line] !== 'string') return null;
  return { w, list, entry, lines: lines as string[] };
}

function withLines(now: unknown, list: unknown[], w: { section: string; index: number; field: string }, entry: Obj, lines: string[] | null) {
  const e: Obj = { ...entry };
  if (lines === null) delete e[w.field];
  else e[w.field] = lines;
  const next = list.slice();
  next[w.index] = e;
  return { ...rootOf(now), [w.section]: next };
}

const linePath = (w: { section: string; index: number; field: string }, line: number) => `${w.section}.${w.index}.${w.field}.${line}`;

/** Enter in a line: what is before `start` stays, what is after `end` becomes the next line. */
export function splitLine(state: DraftState, path: string, start: number, end: number): OpResult {
  const p = lineParts(state.shape, state.now, path);
  if (!p) return NONE(state);
  const text = p.lines[p.w.line];
  if (text === '') return NONE(state);
  const s = Math.max(0, Math.min(start, text.length));
  const e = Math.max(s, Math.min(end, text.length));
  const lines = [...p.lines.slice(0, p.w.line), text.slice(0, s), text.slice(e), ...p.lines.slice(p.w.line + 1)];
  return applied(state, withLines(state.now, p.list, p.w, p.entry, lines), { path: linePath(p.w, p.w.line + 1), at: 0 });
}

/** An empty line below this one. */
export function addLine(state: DraftState, path: string): OpResult {
  const p = lineParts(state.shape, state.now, path);
  if (!p) return NONE(state);
  const lines = [...p.lines.slice(0, p.w.line + 1), '', ...p.lines.slice(p.w.line + 1)];
  return applied(state, withLines(state.now, p.list, p.w, p.entry, lines), { path: linePath(p.w, p.w.line + 1), at: 0 });
}

/** An empty entry below this one, or the first (the last) of a section; for a text section the text itself. */
export function addEntry(state: DraftState, path: string): OpResult {
  const { shape } = state;
  const w = locate(shape, path);
  if (!w || w.kind === 'line') return NONE(state);
  const section = shape.sections[w.section];
  const root = rootOf(state.now);
  if (section.hidden) return NONE(state);
  if (section.kind === 'text') {
    if (w.kind !== 'section') return NONE(state);
    const cur = root[w.section];
    if (typeof cur === 'string' && cur !== '') return NONE(state);
    const r = applied(state, { ...root, [w.section]: '' }, { path: w.section, at: 0 });
    return r.state === state ? { state, focus: { path: w.section, at: 0 } } : r;
  }
  if (section.kind !== 'entries') return NONE(state);
  const list = listAt(state.now, w.section) ?? [];
  const at = w.kind === 'entry' ? w.index + 1 : list.length;
  if (w.kind === 'entry' && w.index >= list.length) return NONE(state);
  const entry = emptyEntry(shape, w.section);
  const next = [...list.slice(0, at), entry, ...list.slice(at)];
  const now = { ...root, [w.section]: next };
  const own = section.first && section.fields?.[section.first] ? `${w.section}.${at}.${section.first}` : null;
  const first = own && getText(now, own) !== undefined ? own : firstTextOf(shape, now, `${w.section}.${at}`);
  return applied(state, now, first ? { path: first, at: 0 } : null);
}

function holder(shape: Shape, now: unknown, path: string): { section: string; base: string; obj: Obj; list?: unknown[]; index?: number } | null {
  const w = locate(shape, path);
  if (!w || w.kind === 'line') return null;
  const section = shape.sections[w.section];
  if (w.kind === 'section') {
    if (section.kind !== 'entry') return null;
    const v = rootOf(now)[w.section];
    return { section: w.section, base: w.section, obj: isObj(v) ? v : {} };
  }
  const list = listAt(now, w.section);
  const entry = list?.[w.index];
  if (!list || !isObj(entry)) return null;
  return { section: w.section, base: `${w.section}.${w.index}`, obj: entry, list, index: w.index };
}

/** The fields an entry (or the header) has no place for on the page: text fields not there, lines fields not there or with no line. */
export function missingFields(shape: Shape, content: unknown, path: string): string[] {
  const h = holder(shape, content, path);
  if (!h) return [];
  const out: string[] = [];
  if (shape.sections[h.section].hidden) return out;
  for (const [name, f] of Object.entries(shape.sections[h.section].fields ?? {})) {
    if (f.hidden) continue;
    const v = h.obj[name];
    if (f.kind === 'text' && (v === undefined || v === null)) out.push(name);
    else if (f.kind === 'lines' && !(Array.isArray(v) && v.length > 0)) out.push(name);
  }
  return out;
}

/** A field that is missing (or empty) becomes an empty text or one empty line. */
export function addField(state: DraftState, path: string, field: string): OpResult {
  const h = holder(state.shape, state.now, path);
  const f = h ? state.shape.sections[h.section].fields?.[field] : undefined;
  if (!h || !f || f.hidden || state.shape.sections[h.section].hidden || (f.kind !== 'text' && f.kind !== 'lines')) return NONE(state);
  const cur = h.obj[field];
  let value: unknown;
  let at: string;
  if (f.kind === 'text') {
    if (typeof cur === 'string' && cur !== '') return NONE(state);
    value = '';
    at = `${h.base}.${field}`;
  } else {
    if (Array.isArray(cur) && cur.length > 0) return NONE(state);
    value = [''];
    at = `${h.base}.${field}.0`;
  }
  const entry = { ...h.obj, [field]: value };
  let now: unknown;
  if (h.list) {
    const list = h.list.slice();
    list[h.index as number] = entry;
    now = { ...rootOf(state.now), [h.section]: list };
  } else now = { ...rootOf(state.now), [h.section]: entry };
  const r = applied(state, now, { path: at, at: 0 });
  return r.state === state ? { state, focus: { path: at, at: 0 } } : r;
}

function swapped<T>(list: T[], i: number, j: number): T[] {
  const copy = list.slice();
  [copy[i], copy[j]] = [copy[j], copy[i]];
  return copy;
}

/** A line among its lines, an entry among its section's entries. The cursor's text is given through to its new place. */
export function move(state: DraftState, path: string, dir: -1 | 1, cursor?: Focus | null): OpResult {
  const { shape } = state;
  const w = locate(shape, path);
  if (!w || w.kind === 'section') return NONE(state);
  if (w.kind === 'line') {
    const p = lineParts(shape, state.now, path);
    const to = w.line + dir;
    if (!p || to < 0 || to >= p.lines.length) return NONE(state);
    const target = linePath(w, to);
    const at = cursor && cursor.path === path ? cursor.at : 'end';
    return applied(state, withLines(state.now, p.list, w, p.entry, swapped(p.lines, w.line, to)), { path: target, at });
  }
  const list = listAt(state.now, w.section);
  const to = w.index + dir;
  if (!list || w.index >= list.length || to < 0 || to >= list.length) return NONE(state);
  const now = { ...rootOf(state.now), [w.section]: swapped(list, w.index, to) };
  const from = `${w.section}.${w.index}`;
  const dest = `${w.section}.${to}`;
  let focus: Focus | null = null;
  if (cursor && (cursor.path === from || cursor.path.startsWith(`${from}.`))) {
    focus = { path: dest + cursor.path.slice(from.length), at: cursor.at };
  } else {
    const first = firstTextOf(shape, now, dest);
    focus = first ? { path: first, at: 'end' } : null;
  }
  return applied(state, now, focus);
}

/**
 * A line (the last one takes the field with it), an entry (the last one takes the section with
 * it) or a section. The cursor goes to the line before at its end, else to the line now at that
 * place, else to the entry's first text; after an entry to the one now at its place or the one
 * before; after a section nowhere.
 */
export function remove(state: DraftState, path: string): OpResult {
  const { shape } = state;
  const w = locate(shape, path);
  if (!w) return NONE(state);
  const root = rootOf(state.now);
  if (w.kind === 'section') {
    if (!(w.section in root)) return NONE(state);
    const next = { ...root };
    delete next[w.section];
    return applied(state, next, null);
  }
  if (w.kind === 'line') {
    const p = lineParts(shape, state.now, path);
    if (!p) return NONE(state);
    const lines = p.lines.filter((_, i) => i !== w.line);
    const now = withLines(state.now, p.list, w, p.entry, lines.length ? lines : null);
    let focus: Focus | null = null;
    if (w.line > 0) focus = { path: linePath(w, w.line - 1), at: 'end' };
    else if (lines.length > 0) focus = { path: linePath(w, 0), at: 0 };
    else {
      const first = firstTextOf(shape, now, `${w.section}.${w.index}`);
      focus = first ? { path: first, at: 'end' } : null;
    }
    return applied(state, now, focus);
  }
  const list = listAt(state.now, w.section);
  if (!list || w.index >= list.length) return NONE(state);
  const rest = list.filter((_, i) => i !== w.index);
  const now: Obj = { ...root };
  if (rest.length) now[w.section] = rest;
  else delete now[w.section];
  const pick = [w.index, w.index - 1].filter((i) => i >= 0 && i < rest.length);
  let focus: Focus | null = null;
  for (const i of pick) {
    const first = firstTextOf(shape, now, `${w.section}.${i}`);
    if (first) {
      focus = { path: first, at: 'end' };
      break;
    }
  }
  return applied(state, now, focus);
}

/** After undo or redo: the cursor's text if it is still there, else the nearest text of its list or entry, else none. */
export function nearestText(shape: Shape, content: unknown, path: string): string | null {
  if (getText(content, path) !== undefined) return path;
  const parts = path.split('.');
  const section = shape.sections[parts[0]];
  if (!section) return null;
  if (section.kind !== 'entries') return null;
  const list = listAt(content, parts[0]);
  if (!list || list.length === 0) return null;
  const index = Math.min(Number(parts[1]), list.length - 1);
  const field = parts[2];
  const entry = list[index];
  if (isObj(entry) && field && section.fields?.[field]?.kind === 'lines' && Number(parts[1]) === index) {
    const lines = entry[field];
    if (Array.isArray(lines) && lines.length > 0) return `${parts[0]}.${index}.${field}.${Math.min(Number(parts[3]), lines.length - 1)}`;
  }
  return firstTextOf(shape, content, `${parts[0]}.${index}`);
}

/**
 * A changed text was left: whatever follows from it is written into `now`, inside the typing's own
 * undo step (undoing the typing undoes this too).
 */
export function settle(state: DraftState, paths: string[]): DraftState {
  if (!state.shape.settled) return state;
  const now = state.shape.settled(state.now, paths);
  return now === state.now ? state : { ...state, now };
}

/** Whether two contents differ in one text and nothing else (same shape, one string value apart). */
export function onlyOneText(a: unknown, b: unknown): boolean {
  let diffs = 0;
  const walk = (x: unknown, y: unknown): boolean => {
    if (x === y) return true;
    if (typeof x === 'string' && typeof y === 'string') {
      diffs++;
      return diffs <= 1;
    }
    if (Array.isArray(x) && Array.isArray(y)) return x.length === y.length && x.every((v, i) => walk(v, y[i]));
    if (isObj(x) && isObj(y)) {
      const keys = new Set([...Object.keys(x), ...Object.keys(y)]);
      for (const k of keys) {
        if ((k in x) !== (k in y)) return false;
        if (!walk(x[k], y[k])) return false;
      }
      return true;
    }
    return false;
  };
  return walk(a, b) && diffs === 1;
}
