// What is special about the experience section: positions at one employer are shown as one
// company. The view says which positions stand together (`data-company`, the indexes of each
// company's positions in the order shown); companies stand where their first position stands in
// the list, and the positions inside one company are put in order by date by the server, so that
// only a whole company can be moved. The shape (resume-shape.ts) names these functions.
import { emptyEntry, firstTextOf, locate, type DraftState, type Focus, type OpResult } from './draft';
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
  const undo = [...state.undo, state.now];
  return { state: { ...state, now, undo, redo: [], stepKey: null }, focus };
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
  const first = firstTextOf(state.shape, now, `${SECTION}.${at}`);
  return commit(state, now, first ? { path: first, at: 0 } : null);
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

const nameKey = (v: unknown) => textOf(v).trim().toLowerCase();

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
    const same = name ? list.findIndex((e, j) => j !== i && isObj(e) && nameKey(e.company) === name) : -1;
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
