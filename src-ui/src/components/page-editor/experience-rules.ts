// What is special about the experience section: positions at one employer are shown as one
// company. The view says which positions stand together (`data-company`, the indexes of each
// company's positions in the order shown); companies stand where their first position stands in
// the list, and the positions inside one company are put in order by date by the server, so that
// only a whole company can be moved. The shape (resume-shape.ts) names these functions.
import { emptyEntry, firstTextOf, locate, push, type DraftState, type Focus, type OpResult } from './draft';
import { newGroupId } from '@/lib/group-id';

export const SECTION = 'experience';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const NONE = (state: DraftState): OpResult => ({ state, focus: null });

function listOf(now: unknown): unknown[] | null {
  const v = isObj(now) ? now[SECTION] : undefined;
  return Array.isArray(v) ? v : null;
}

/** The companies of the view: usable only when they are every index of the list exactly once. */
export function isPermutation(groups: number[][], size: number): boolean {
  const seen = new Set<number>();
  for (const g of groups) {
    if (g.length === 0) return false;
    for (const i of g) {
      if (!Number.isInteger(i) || i < 0 || i >= size || seen.has(i)) return false;
      seen.add(i);
    }
  }
  return seen.size === size;
}

/** `data-company="0 2 3"` marks, in the page's order, as lists of indexes. */
export function companiesOfHtml(html: string, attribute = 'data-company'): number[][] {
  const out: number[][] = [];
  const re = new RegExp(`${attribute}="([0-9 ]*)"`, 'g');
  for (let m = re.exec(html); m; m = re.exec(html)) {
    out.push(m[1].split(/\s+/).filter(Boolean).map(Number));
  }
  return out;
}

const withList = (state: DraftState, list: unknown[]) => ({ ...(isObj(state.now) ? state.now : {}), [SECTION]: list });

function commit(state: DraftState, now: unknown, focus: Focus | null): OpResult {
  if (JSON.stringify(now) === JSON.stringify(state.now)) return NONE(state);
  return { state: { ...state, now, undo: push(state.undo, state.now), redo: [], stepKey: null }, focus };
}

/** Moves a whole company up or down: the list becomes the companies one after another in the new order. */
export function moveCompany(state: DraftState, groups: number[][], group: number, dir: -1 | 1, cursor?: Focus | null): OpResult {
  const list = listOf(state.now);
  const to = group + dir;
  if (!list || !isPermutation(groups, list.length) || group < 0 || group >= groups.length || to < 0 || to >= groups.length) return NONE(state);
  const order = groups.map((g) => g.slice().sort((a, b) => a - b));
  [order[group], order[to]] = [order[to], order[group]];
  const flat = order.flat();
  const next = flat.map((old) => list[old]);
  const newIndex = new Map(flat.map((old, i) => [old, i]));
  const now = withList(state, next);
  let focus: Focus | null = null;
  const m = cursor ? /^experience\.(\d+)(\..*)?$/.exec(cursor.path) : null;
  if (cursor && m && newIndex.has(Number(m[1]))) {
    focus = { path: `${SECTION}.${newIndex.get(Number(m[1]))}${m[2] ?? ''}`, at: cursor.at };
  } else {
    const first = firstTextOf(state.shape, now, `${SECTION}.${newIndex.get(order[to][0])}`);
    focus = first ? { path: first, at: 'end' } : null;
  }
  return commit(state, now, focus);
}

/** An empty position right after the lowest index of the company: the server then shows it right after that company. */
export function addCompanyBelow(state: DraftState, groups: number[][], group: number): OpResult {
  const list = listOf(state.now);
  if (!list || !isPermutation(groups, list.length) || group < 0 || group >= groups.length) return NONE(state);
  const at = Math.min(...groups[group]) + 1;
  const next = [...list.slice(0, at), emptyEntry(state.shape, SECTION), ...list.slice(at)];
  const now = withList(state, next);
  const title = state.shape.sections[SECTION]?.first ?? 'company';
  return commit(state, now, { path: `${SECTION}.${at}.${title}`, at: 0 });
}

const textOf = (v: unknown) => (typeof v === 'string' ? v : '');

/** Another position at this company, after the current one, with the company's name and the same group. */
export function addPositionAt(state: DraftState, groups: number[][], entryPath: string): OpResult {
  const list = listOf(state.now);
  const w = locate(state.shape, entryPath);
  if (!list || !w || w.kind !== 'entry' || w.section !== SECTION || !isPermutation(groups, list.length)) return NONE(state);
  const current = list[w.index];
  if (!isObj(current)) return NONE(state);
  const company = groups.find((g) => g.includes(w.index)) ?? [w.index];
  let id = textOf(current.employer_group);
  let base = list;
  if (!id) {
    id = newGroupId();
    base = list.map((e, i) => (company.includes(i) && isObj(e) ? { ...e, employer_group: id } : e));
  }
  const entry = { ...emptyEntry(state.shape, SECTION), company: textOf(current.company), employer_group: id };
  const at = w.index + 1;
  const now = withList(state, [...base.slice(0, at), entry, ...base.slice(at)]);
  return commit(state, now, { path: `${SECTION}.${at}.title`, at: 0 });
}

/** Names that say nothing about who the employer is (src-api/app/services/employers.py `PLACEHOLDERS`, as it normalises them): two of them are not one company. */
export const PLACEHOLDER_NAMES = ['confidential', 'n a', 'na', 'none', 'not disclosed', 'not specified', 'tbd', 'undisclosed', 'unknown', 'various'];
/** What may stand at a name's end without making it another company (`LEGAL_FORMS` there). */
export const LEGAL_FORM_WORDS = ['co', 'company', 'corp', 'corporation', 'gmbh', 'inc', 'incorporated', 'limited', 'llc', 'llp', 'lp', 'ltd', 'plc', 'pllc', 'pty'];

/**
 * The key two company names are compared by, as `normalise_company` on the server makes it. Who
 * stands together on a page is worked out there only; this is for what an edit means to keep together.
 */
export function nameKey(v: unknown): string {
  const words = textOf(v)
    .normalize('NFKD')
    .replace(/([\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}])\p{M}+/gu, '$1')
    .normalize('NFC')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[.'\u2019\u2018`]/g, '')
    .replace(/[^\p{L}\p{N}\p{M}+#]+/gu, ' ')
    .trim()
    .split(' ');
  if (words.length > 1 && words[0] === 'the') words.shift();
  while (words.length > 1 && LEGAL_FORM_WORDS.includes(words[words.length - 1])) words.pop();
  return words.join(' ');
}

export const isPlaceholder = (name: unknown): boolean => PLACEHOLDER_NAMES.includes(nameKey(name));

/**
 * A changed text was left. A heading over several positions that was renamed keeps them together;
 * one position that was renamed joins a company of that name, or stays under a heading it shares
 * a group with, or loses its group. A typed end date means the position is no longer current.
 */
export function settledExperience(content: unknown, paths: string[]): unknown {
  const list = listOf(content);
  if (!list) return content;
  const at = paths
    .map((p) => /^experience\.(\d+)\.(\w+)$/.exec(p))
    .filter((m): m is RegExpExecArray => !!m)
    .map((m) => ({ i: Number(m[1]), field: m[2] }))
    .filter(({ i }) => i < list.length && isObj(list[i]));
  let next = list;
  const set = (i: number, patch: (e: Obj) => Obj) => {
    if (next === list) next = list.slice();
    next[i] = patch(next[i] as Obj);
  };

  const names = at.filter((a) => a.field === 'company');
  if (names.length > 1) {
    const idx = names.map((a) => a.i);
    const ids = idx.map((i) => textOf((list[i] as Obj).employer_group));
    const id = ids.find(Boolean) ?? newGroupId();
    for (const i of idx) if (textOf((list[i] as Obj).employer_group) !== id) set(i, (e) => ({ ...e, employer_group: id }));
  } else if (names.length === 1) {
    const i = names[0].i;
    const me = list[i] as Obj;
    const name = nameKey(me.company);
    const group = textOf(me.employer_group);
    const same = name && !isPlaceholder(me.company) ? list.findIndex((e, j) => j !== i && isObj(e) && nameKey(e.company) === name) : -1;
    if (same >= 0) {
      const theirs = textOf((list[same] as Obj).employer_group);
      if (theirs !== group) {
        set(i, (e) => {
          const out = { ...e };
          if (theirs) out.employer_group = theirs;
          else delete out.employer_group;
          return out;
        });
      }
    } else if (group && !list.some((e, j) => j !== i && isObj(e) && textOf(e.employer_group) === group)) {
      set(i, (e) => {
        const out = { ...e };
        delete out.employer_group;
        return out;
      });
    }
  }

  for (const a of at) {
    if (a.field !== 'end_date') continue;
    const e = (next[a.i] ?? list[a.i]) as Obj;
    if (textOf(e.end_date).trim() && 'current' in e) {
      set(a.i, (x) => {
        const out = { ...x };
        delete out.current;
        return out;
      });
    }
  }

  return next === list ? content : { ...(content as Obj), [SECTION]: next };
}

/** The positions a company heading writes to: those with its group and its name (the path itself first). */
export function companyPaths(content: unknown, path: string): string[] {
  const list = listOf(content);
  const m = /^experience\.(\d+)\.company$/.exec(path);
  if (!list || !m) return [path];
  const me = list[Number(m[1])];
  if (!isObj(me) || !nameKey(me.company)) return [path];
  const group = textOf(me.employer_group);
  const out = [path];
  list.forEach((e, j) => {
    if (j === Number(m[1]) || !isObj(e) || nameKey(e.company) !== nameKey(me.company)) return;
    if (!group && isPlaceholder(me.company)) return;
    if (textOf(e.employer_group) === group) out.push(`${SECTION}.${j}.company`);
  });
  return out;
}

// Whether another position is shown under the same name: by group where there is one, else by name.
function sharesName(list: unknown[], index: number): boolean {
  const me = list[index];
  if (!isObj(me) || !nameKey(me.company)) return false;
  const group = textOf(me.employer_group);
  return list.some((e, j) => {
    if (j === index || !isObj(e) || nameKey(e.company) !== nameKey(me.company)) return false;
    return group ? textOf(e.employer_group) === group : !textOf(e.employer_group) && !isPlaceholder(me.company);
  });
}

/** A company's name shown once for several positions has no place of its own on each of them. */
export function hasPlace(content: unknown, index: number, field: string): boolean {
  if (field !== 'company') return true;
  const list = listOf(content);
  return !list || !sharesName(list, index);
}

/** The text that stands for a position none of whose own texts is there: the name over its company. */
export function headingOf(content: unknown, index: number): string | null {
  const list = listOf(content);
  if (!list) return null;
  const first = companyPaths(content, `${SECTION}.${index}.company`)
    .map((p) => Number(p.split('.')[1]))
    .reduce((a, b) => Math.min(a, b), index);
  return `${SECTION}.${first}.company`;
}

/**
 * What a save keeps: a position with nothing but a company name goes when another one of its
 * group that stays has that name; when all of them are like that the first stays.
 */
export function withoutBare(entries: Record<string, unknown>[]): Record<string, unknown>[] {
  const bare = (e: Record<string, unknown>) => Object.keys(e).every((k) => k === 'company' || k === 'employer_group' || k === 'current');
  const said = (e: Record<string, unknown>) => `${textOf(e.employer_group).trim()}|${nameKey(e.company)}`;
  return entries.filter((e, i) => {
    if (!textOf(e.employer_group).trim() || !bare(e)) return true;
    // Its name is still said by another one that stays: one with a text of its own, or the first like it.
    return !entries.some((o, j) => j !== i && said(o) === said(e) && (!bare(o) || j < i));
  });
}
