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
}

export interface SectionShape {
  /** `text`: one text. `entry`: one object. `entries`: a list of objects. */
  kind: 'text' | 'entry' | 'entries';
  label: string;
  fields?: Record<string, FieldShape>;
}

export interface Shape {
  sections: Record<string, SectionShape>;
  /** Leaving this text asks for a new view of the page (it changes grouping, order or wording around it). */
  redraw: (path: string[]) => boolean;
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
  if (section.kind === 'text') return parts.length === 1;
  if (section.kind === 'entry') return parts.length === 2 && section.fields?.[parts[1]]?.kind === 'text';
  // entries
  if (parts.length < 3 || !isIndex(parts[1])) return false;
  const list = root[parts[0]];
  const entry = Array.isArray(list) ? list[Number(parts[1])] : undefined;
  if (!isObj(entry)) return false;
  const field = section.fields?.[parts[2]];
  if (!field) return false;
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

function push(steps: unknown[], content: unknown): unknown[] {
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

function cleanField(kind: FieldKind, v: unknown): unknown {
  if (kind === 'lines') {
    const lines = Array.isArray(v) ? v.map(cleanText).filter((t): t is string => t !== undefined) : [];
    return lines.length ? lines : undefined;
  }
  if (kind === 'flag') return v === true ? true : undefined;
  return cleanText(v);
}

function cleanEntry(fields: Record<string, FieldShape>, v: unknown): Obj | undefined {
  if (!isObj(v)) return undefined;
  const out: Obj = {};
  let text = false;
  for (const [name, field] of Object.entries(fields)) {
    const c = cleanField(field.kind, v[name]);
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
      const list = Array.isArray(v) ? v.map((e) => cleanEntry(section.fields ?? {}, e)).filter((e): e is Obj => !!e) : [];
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
