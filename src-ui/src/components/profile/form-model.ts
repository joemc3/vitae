// What an open form holds, and the pure steps between typed text and the entry that is saved.
import type { ReactNode } from 'react';
import type { ProfileListSection } from '@/services/api';

export type SectionKey = 'basics' | ProfileListSection;
export type Entry = Record<string, unknown>;

export interface FieldSpec {
  label: string;
  /** text: one line; multiline: a textarea; lines: a textarea, one value per line; bool: a checkbox. */
  kind: 'text' | 'multiline' | 'lines' | 'bool';
  hint?: string;
}

export interface SectionDef<T extends object> {
  key: SectionKey;
  /** basics is one object; the others are lists of entries. */
  kind: 'list' | 'object';
  title: string;
  /** "Add a position", "Add a skill group" */
  noun: string;
  /** Said when the section has no entries. */
  empty: string;
  /** Where a new entry goes. */
  addAt: 'first' | 'last';
  formNote?: string;
  /** Every field of the entry type, so that one added to the type and forgotten fails the type-check. null: not shown. */
  fields: Record<keyof T, FieldSpec | null>;
  /** Names an entry in buttons and dialogs: "Staff Engineer at Northwind Traders". */
  label: (entry: T) => string;
  view: (entry: T) => ReactNode;
}
export type AnySection = SectionDef<Entry>;

export function defineSection<T extends object>(def: SectionDef<T>): AnySection {
  return def as unknown as AnySection;
}

export function shownFields(def: AnySection): [string, FieldSpec][] {
  return Object.entries(def.fields).filter((e): e is [string, FieldSpec] => e[1] !== null);
}

export type Draft = Record<string, string | boolean>;

export interface Problem {
  /** The field it stands beside; null: at the top of the form. */
  field: string | null;
  msg: string;
}

export interface Request {
  base: unknown;
  value: unknown;
  /** Index of this form's entry in `value` (lists). */
  entryIndex: number | null;
}

export interface FormState {
  /** new: becomes a new entry of the list. edit: replaces the entry at `index` of `base`. */
  mode: 'new' | 'edit';
  index: number | null;
  /** The section as it was when the form opened (or as last loaded after a conflict). */
  base: unknown;
  /** The entry as the form opened: what "untouched" is measured against. */
  seed: Entry;
  /** What an edit replaces: untouched fields keep its values exactly. */
  target: Entry;
  draft: Draft;
  /** For a new entry: where it goes. A number is an index into base. */
  place: 'first' | 'last' | number;
  problems: Problem[];
  /** Counts refusals, so that focus moves to the first problem each time. */
  problemsVersion: number;
  notice: string;
  /** "Stored now: ..." beside basics fields changed somewhere else. */
  notes: Record<string, string>;
  /** The save whose answer was lost: sent again, exactly, before the next. */
  unanswered: Request | null;
  /** A conflict whose reload failed: the page may not show what is stored. */
  notLoaded: boolean;
  /** The end date that ticking "I work here now" took away. */
  endWas: string;
}

export function textOf(spec: FieldSpec, v: unknown): string | boolean {
  if (spec.kind === 'bool') return v === true;
  if (spec.kind === 'lines') return Array.isArray(v) ? v.map(String).join('\n') : '';
  return typeof v === 'string' ? v : v == null ? '' : String(v);
}

export function draftOf(def: AnySection, entry: Entry): Draft {
  const draft: Draft = {};
  for (const [name, spec] of shownFields(def)) draft[name] = textOf(spec, entry[name]);
  return draft;
}

export function touchedFields(def: AnySection, f: FormState): string[] {
  return shownFields(def)
    .filter(([name, spec]) => f.draft[name] !== textOf(spec, f.seed[name]))
    .map(([name]) => name);
}

export function isDirty(def: AnySection, f: FormState): boolean {
  return f.unanswered !== null || touchedFields(def, f).length > 0;
}

function valueOf(spec: FieldSpec, typed: string | boolean): unknown {
  if (spec.kind === 'bool') return typed === true;
  const text = String(typed);
  if (spec.kind === 'lines') {
    return text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
  }
  return text.trim() === '' ? null : text;
}

// A field whose text was not touched keeps what is stored, exactly (a null stays null, a
// highlight with a line break in it is not split); only typed fields are read from the text.
export function buildEntry(def: AnySection, f: FormState): Entry {
  const entry: Entry = { ...f.target };
  for (const name of touchedFields(def, f)) {
    entry[name] = valueOf(def.fields[name]!, f.draft[name]);
  }
  return entry;
}

export function listOf(base: unknown): Entry[] {
  return Array.isArray(base) ? (base as Entry[]) : [];
}

export function insertAt(f: FormState): number {
  const n = listOf(f.base).length;
  return f.place === 'first' ? 0 : f.place === 'last' ? n : Math.min(Math.max(f.place, 0), n);
}

/** The whole-section request for what is typed now. */
export function buildRequest(def: AnySection, f: FormState): Request {
  const entry = buildEntry(def, f);
  if (def.kind === 'object') return { base: f.base, value: entry, entryIndex: null };
  const list = listOf(f.base);
  if (f.mode === 'edit' && f.index !== null) {
    return { base: f.base, value: list.map((e, i) => (i === f.index ? entry : e)), entryIndex: f.index };
  }
  const at = insertAt(f);
  return { base: f.base, value: [...list.slice(0, at), entry, ...list.slice(at)], entryIndex: at };
}

const blank = (v: unknown) => v == null || v === '' || (Array.isArray(v) && v.length === 0);

/** The same entry, as far as the app knows its fields (employer_group aside, missing = null = blank). */
export function sameEntry(def: AnySection, a: Entry, b: Entry): boolean {
  return shownFields(def).every(([name, spec]) => {
    const x = a[name];
    const y = b[name];
    if (blank(x) && blank(y)) return true;
    if (spec.kind === 'bool') return (x === true) === (y === true);
    return JSON.stringify(x) === JSON.stringify(y);
  });
}

export function newForm(def: AnySection, base: unknown, init: Partial<FormState> & { seed: Entry }): FormState {
  return {
    mode: 'new',
    index: null,
    base,
    target: init.seed,
    draft: draftOf(def, init.seed),
    place: def.addAt,
    problems: [],
    problemsVersion: 0,
    notice: '',
    notes: {},
    unanswered: null,
    notLoaded: false,
    endWas: '',
    ...init,
  };
}

/** The server's refusal (422): `detail` is a list of {loc, msg}, or a sentence. */
export function problemsOf(def: AnySection, detail: unknown, entryIndex: number | null): Problem[] {
  if (typeof detail === 'string') return [{ field: null, msg: detail }];
  if (!Array.isArray(detail)) return [{ field: null, msg: 'This could not be saved.' }];
  const known = new Set(shownFields(def).map(([n]) => n));
  return detail.map((item) => {
    const msg = typeof item?.msg === 'string' ? item.msg : 'This could not be saved.';
    let loc: unknown[] = Array.isArray(item?.loc) ? item.loc : [];
    // A shape error from pydantic comes as ["body", "value", ...].
    if (loc[0] === 'body') loc = loc.slice(1);
    if (loc[0] === 'value') loc = loc.slice(1);
    if (def.kind === 'list') {
      if (loc[0] !== entryIndex) return { field: null, msg };
      loc = loc.slice(1);
    }
    const field = typeof loc[0] === 'string' && known.has(loc[0]) ? loc[0] : null;
    return { field, msg };
  });
}

// Our own save, whose answer was lost, turned out to have been written: the entry is now one of
// the stored list, so what is typed on top is an edit of it.
export function afterOwnSave(def: AnySection, f: FormState, saved: unknown): FormState {
  const done = { unanswered: null, problems: [], notice: '', notes: {}, notLoaded: false };
  // The saved entry is also the new seed: text typed back to what it was before the lost save
  // is then a change from what is stored, not "untouched".
  if (def.kind === 'object') {
    const now = (saved ?? {}) as Entry;
    return { ...f, ...done, base: now, target: now, seed: now };
  }
  const list = listOf(saved);
  const at = f.unanswered?.entryIndex ?? null;
  const target = (at === null ? undefined : list[at]) ?? f.target;
  return { ...f, ...done, base: list, mode: 'edit', index: at, target, seed: target };
}

const CONFLICT_BASICS =
  'What is stored now is loaded. Your typed text is kept, and saving writes only the fields you changed.';
const CONFLICT_ENTRY = 'The list was loaded again. Your typed text is kept.';
const CONFLICT_MOVED = 'The list was loaded again. Your typed text is kept, and saving changes this entry where it is now.';
const CONFLICT_GONE =
  'The entry you were editing was changed or removed in the meantime. Saving adds your text as a new entry; what is stored stays.';
const CONFLICT_CHANGED =
  'This entry was changed somewhere else. Its stored text is shown beside the fields you changed. Saving replaces it with what you typed.';

// Somebody else changed the section: the form takes what is stored as its base and keeps the text.
export function afterConflict(def: AnySection, f: FormState, stored: unknown, detail: string): FormState {
  const done = { unanswered: null, problems: [] as Problem[], notLoaded: false };
  if (def.kind === 'object') {
    const now = (stored ?? {}) as Entry;
    const touched = new Set(touchedFields(def, f));
    const draft = { ...f.draft };
    const notes: Record<string, string> = {};
    for (const [name, spec] of shownFields(def)) {
      const text = textOf(spec, now[name]);
      if (!touched.has(name)) {
        draft[name] = text;
      } else if (text !== draft[name] && (text !== textOf(spec, f.seed[name]) || name in f.notes)) {
        notes[name] = String(text);
      }
    }
    return { ...f, ...done, base: now, target: now, seed: now, draft, notes, notice: `${detail} ${CONFLICT_BASICS}` };
  }
  const list = listOf(stored);
  if (f.mode === 'edit') {
    let found = -1;
    list.forEach((e, k) => {
      if (sameEntry(def, e, f.seed) && (found < 0 || Math.abs(k - (f.index ?? 0)) < Math.abs(found - (f.index ?? 0)))) {
        found = k;
      }
    });
    if (found >= 0) {
      return { ...f, ...done, base: list, index: found, target: list[found], notice: `${detail} ${found === f.index ? CONFLICT_ENTRY : CONFLICT_MOVED}` };
    }
    // Changed in place: the list is as long as the one the form opened with, every other place is
    // unchanged, the entry at the form's place is none of the old entries, and it still shares a
    // non-empty field text with the entry the form opened with. Anything else (another entry put
    // there, the list replaced) is not the edited entry, and the text is added as a new one.
    const old = listOf(f.base);
    const at = f.index;
    const shares = (e: Entry) =>
      shownFields(def).some(([name, spec]) => {
        const text = textOf(spec, f.seed[name]);
        return typeof text === 'string' && text.trim() !== '' && textOf(spec, e[name]) === text;
      });
    if (
      at !== null &&
      at >= 0 &&
      at < list.length &&
      list.length === old.length &&
      list.every((e, i) => i === at || sameEntry(def, e, old[i])) &&
      !old.some((e) => sameEntry(def, e, list[at])) &&
      shares(list[at])
    ) {
      const now = list[at];
      const touched = new Set(touchedFields(def, f));
      const draft = { ...f.draft };
      const notes: Record<string, string> = {};
      for (const [name, spec] of shownFields(def)) {
        const text = textOf(spec, now[name]);
        if (!touched.has(name)) draft[name] = text;
        else if (text !== draft[name]) notes[name] = String(text);
      }
      return { ...f, ...done, base: list, index: at, target: now, seed: now, draft, notes, notice: `${detail} ${CONFLICT_CHANGED}` };
    }
    return { ...f, ...done, base: list, mode: 'new', index: null, target: f.seed, place: def.addAt, notice: `${detail} ${CONFLICT_GONE}` };
  }
  return { ...f, ...done, base: list, notice: `${detail} ${CONFLICT_ENTRY}` };
}
