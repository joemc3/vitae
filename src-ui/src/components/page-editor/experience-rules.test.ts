import { describe, expect, it } from 'vitest';
import { redo, setText, startDraft, undo, settle, type DraftState } from './draft';
import { RESUME_SHAPE as shape } from './resume-shape';
import { addCompanyBelow, addPositionAt, companiesOfHtml, isPermutation, moveCompany, settledExperience } from './experience-rules';

type Pos = { company?: string; title?: string; employer_group?: string; end_date?: string; current?: boolean; bullets?: string[] };
const fresh = (experience: Pos[]): DraftState => startDraft(shape, { content: { experience }, revision: 1 });
const list = (s: DraftState) => (s.now as { experience: Pos[] }).experience;
const names = (s: DraftState) => list(s).map((p) => `${p.company}:${p.title}`);

// A, B, A, C in the list: shown as A (0 2), B (1), C (3).
const alternating = (): Pos[] => [
  { company: 'A', title: 'a0' }, { company: 'B', title: 'b1' }, { company: 'A', title: 'a2' }, { company: 'C', title: 'c3' },
];
const groups = [[0, 2], [1], [3]];

describe('companies of the view', () => {
  it('reads data-company marks in the page order, and knows a permutation', () => {
    const html = '<div data-company="0 2"></div><div data-company="1"></div><p data-company="3"></p>';
    expect(companiesOfHtml(html)).toEqual(groups);
    expect(companiesOfHtml('<div></div>')).toEqual([]);
    expect(isPermutation(groups, 4)).toBe(true);
    expect(isPermutation([[0], [1]], 3)).toBe(false);
    expect(isPermutation([[0, 1], [1]], 2)).toBe(false);
    expect(isPermutation([[0, 5]], 2)).toBe(false);
    expect(isPermutation([[]], 0)).toBe(false);
    expect(isPermutation([], 0)).toBe(true);
  });
});

describe('moving a company', () => {
  it('writes the companies one after another, the cursor following its text', () => {
    const s = fresh(alternating());
    const down = moveCompany(s, groups, 0, 1, { path: 'experience.2.title', at: 1 });
    expect(names(down.state)).toEqual(['B:b1', 'A:a0', 'A:a2', 'C:c3']);
    expect(down.focus).toEqual({ path: 'experience.2.title', at: 1 });
    expect(undo(down.state).now).toEqual(s.now);
    expect(redo(undo(down.state)).now).toEqual(down.state.now);
    expect(down.state.undo).toHaveLength(1);
    const up = moveCompany(s, groups, 2, -1, { path: 'experience.3.title', at: 0 });
    expect(names(up.state)).toEqual(['A:a0', 'A:a2', 'C:c3', 'B:b1']);
    expect(up.focus).toEqual({ path: 'experience.2.title', at: 0 });
  });

  it('cannot move the first up or the last down, nor with marks that do not fit', () => {
    const s = fresh(alternating());
    expect(moveCompany(s, groups, 0, -1).state).toBe(s);
    expect(moveCompany(s, groups, 2, 1).state).toBe(s);
    expect(moveCompany(s, [[0, 2], [1]], 0, 1).state).toBe(s);
    expect(moveCompany(s, [], 0, 1).state).toBe(s);
  });

  it('puts the cursor in the first text of the company when it had no text', () => {
    const s = fresh(alternating());
    const r = moveCompany(s, groups, 1, 1);
    expect(names(r.state)).toEqual(['A:a0', 'A:a2', 'C:c3', 'B:b1']);
    expect(r.focus).toEqual({ path: 'experience.3.company', at: 'end' });
  });

  it('moves one company only: moving again and again goes through all places', () => {
    let s = fresh([{ company: 'A' }, { company: 'B' }, { company: 'C' }]);
    s = moveCompany(s, [[0], [1], [2]], 0, 1).state;
    s = moveCompany(s, [[0], [1], [2]], 1, 1).state;
    expect(list(s).map((p) => p.company)).toEqual(['B', 'C', 'A']);
  });
});

describe('adding a company or a position', () => {
  it('adds another company right after the lowest index of this one', () => {
    const s = fresh(alternating());
    const r = addCompanyBelow(s, groups, 0);
    expect(names(r.state)).toEqual(['A:a0', ':', 'B:b1', 'A:a2', 'C:c3']);
    expect(r.focus).toEqual({ path: 'experience.1.title', at: 0 });
    expect(undo(r.state).now).toEqual(s.now);
    const last = addCompanyBelow(s, groups, 2);
    expect(list(last.state)).toHaveLength(5);
    expect(names(last.state)[4]).toBe(':');
    expect(addCompanyBelow(s, [[0]], 0).state).toBe(s);
    expect(addCompanyBelow(s, groups, 7).state).toBe(s);
  });

  it('adds a position with the company name and the same group', () => {
    const s = fresh([{ company: 'Acme', title: 't', employer_group: 'g1' }, { company: 'Acme', title: 'u', employer_group: 'g1' }]);
    const r = addPositionAt(s, [[0, 1]], 'experience.0');
    expect(list(r.state)[1]).toMatchObject({ company: 'Acme', title: '', employer_group: 'g1', bullets: [''] });
    expect(list(r.state)).toHaveLength(3);
    expect(r.focus).toEqual({ path: 'experience.1.title', at: 0 });
    expect(undo(r.state).now).toEqual(s.now);
  });

  it('gives one new id to every position of the company when the current one has none', () => {
    const s = fresh(alternating());
    const r = addPositionAt(s, groups, 'experience.0');
    const ids = list(r.state).map((p) => p.employer_group);
    expect(ids[0]).toBeTruthy();
    expect(ids[1]).toBe(ids[0]);
    expect(ids[3]).toBe(ids[0]); // the old a2
    expect(list(r.state)[2].employer_group).toBeUndefined(); // B
    expect(ids[4]).toBeUndefined(); // C
    expect(list(r.state)[3].title).toBe('a2');
    expect(ids[0]!.length).toBeLessThanOrEqual(64);
    expect(undo(r.state).now).toEqual(s.now);
    expect(addPositionAt(s, groups, 'experience.9').state).toBe(s);
    expect(addPositionAt(s, groups, 'experience.0.bullets.0').state).toBe(s);
    expect(addPositionAt(s, [[0]], 'experience.0').state).toBe(s);
  });
});

describe('settled', () => {
  it('a heading over several positions keeps its positions together, whatever the name', () => {
    const had = [{ company: 'New', employer_group: 'g' }, { company: 'New', employer_group: 'g' }];
    expect(settledExperience({ experience: had }, ['experience.0.company', 'experience.1.company'])).toEqual({ experience: had });
    const bare = settledExperience({ experience: [{ company: 'New' }, { company: 'New' }, { company: 'Z' }] }, ['experience.0.company', 'experience.1.company']) as { experience: Pos[] };
    expect(bare.experience[0].employer_group).toBeTruthy();
    expect(bare.experience[1].employer_group).toBe(bare.experience[0].employer_group);
    expect(bare.experience[2].employer_group).toBeUndefined();
  });

  it('one position renamed to a name another has takes that one\'s group, or none', () => {
    const c = { experience: [{ company: ' acme ', employer_group: 'x' }, { company: 'Acme', employer_group: 'g' }] };
    const a = settledExperience(c, ['experience.0.company']) as { experience: Pos[] };
    expect(a.experience[0].employer_group).toBe('g');
    const d = { experience: [{ company: 'ACME', employer_group: 'x' }, { company: 'Acme' }] };
    const b = settledExperience(d, ['experience.0.company']) as { experience: Pos[] };
    expect('employer_group' in b.experience[0]).toBe(false);
  });

  it('one position renamed keeps the group it shares, or loses a group that is its own', () => {
    const shared = { experience: [{ company: 'Own name', employer_group: 'g' }, { company: 'Acme', employer_group: 'g' }] };
    expect(settledExperience(shared, ['experience.0.company'])).toBe(shared);
    const alone = { experience: [{ company: 'Other', employer_group: 'g' }, { company: 'Acme', employer_group: 'h' }] };
    const r = settledExperience(alone, ['experience.0.company']) as { experience: Pos[] };
    expect('employer_group' in r.experience[0]).toBe(false);
    expect(r.experience[1].employer_group).toBe('h');
    const none = { experience: [{ company: 'Other' }] };
    expect(settledExperience(none, ['experience.0.company'])).toBe(none);
    // an empty name matches nobody
    const blank = { experience: [{ company: '', employer_group: 'g' }, { company: '' }] };
    const b = settledExperience(blank, ['experience.0.company']) as { experience: Pos[] };
    expect('employer_group' in b.experience[0]).toBe(false);
  });

  it('a typed end date clears current, clearing it does not set it', () => {
    const c = { experience: [{ company: 'A', end_date: '2020', current: true }] };
    const r = settledExperience(c, ['experience.0.end_date']) as { experience: Pos[] };
    expect('current' in r.experience[0]).toBe(false);
    const blank = { experience: [{ company: 'A', end_date: '  ', current: true }] };
    expect(settledExperience(blank, ['experience.0.end_date'])).toBe(blank);
    const empty = { experience: [{ company: 'A', end_date: '' }] };
    expect(settledExperience(empty, ['experience.0.end_date'])).toBe(empty);
  });

  it('is one undo step with the typing, and Escape (nothing changed) is never settled', () => {
    let s = fresh([{ company: 'Own', employer_group: 'g' }, { company: 'Acme' }]);
    s = setText(s, ['experience.0.company'], 'Acme', { time: 1 });
    const t = settle(s, ['experience.0.company']);
    expect('employer_group' in list(t)[0]).toBe(false);
    expect(t.undo).toHaveLength(1);
    const back = undo(t);
    expect(list(back)[0]).toEqual({ company: 'Own', employer_group: 'g' });
    expect(redo(back).now).toEqual(settle(s, ['experience.0.company']).now);
    // text as it was: the person's code does not call settle at all; and calling it with no change is harmless
    const same = fresh([{ company: 'A', employer_group: 'g' }, { company: 'B', employer_group: 'g' }]);
    expect(settle(same, ['experience.0.company'])).toBe(same);
  });
});

describe('the undo steps of a company operation', () => {
  it('stop at the limit', async () => {
    const { UNDO_LIMIT } = await import('./draft');
    let s = fresh([{ company: 'A' }]);
    for (let i = 0; i < UNDO_LIMIT + 5; i++) s = addCompanyBelow(s, [[0]].length === 1 ? Array.from({ length: list(s).length }, (_, k) => [k]) : [], 0).state;
    expect(s.undo.length).toBe(UNDO_LIMIT);
  });
});

describe('placeholder names', () => {
  it('know the names the server knows, with case, dots and spaces ignored', async () => {
    const { isPlaceholder, PLACEHOLDER_NAMES } = await import('./experience-rules');
    expect(PLACEHOLDER_NAMES).toContain('confidential');
    for (const n of ['Confidential', ' CONFIDENTIAL ', 'N/A', 'n.a.', 'TBD', 'Not  specified', 'Confidential Ltd', 'Confidential Company']) expect(isPlaceholder(n), n).toBe(true);
    for (const n of ['Acme', '', undefined, 'Confidential Partners']) expect(isPlaceholder(n), String(n)).toBe(false);
  });

  it('never join: a position renamed "Confidential" takes no group from another one', () => {
    const c = { experience: [{ company: 'Confidential', employer_group: 'x' }, { company: 'Confidential', employer_group: 'g' }] };
    const r = settledExperience(c, ['experience.0.company']) as { experience: Pos[] };
    expect(r.experience[0].employer_group).toBeUndefined();
    expect(r.experience[1].employer_group).toBe('g');
  });
});

describe('what a save keeps of positions with only a company name', () => {
  it('never takes away a name that no other position of the group says', async () => {
    const { withoutBare } = await import('./experience-rules');
    const lead = { company: 'Acme', title: 'Lead', employer_group: 'g' };
    const other = { company: 'Beta Labs', employer_group: 'g' };
    expect(withoutBare([lead, other])).toEqual([lead, other]);
    const nameless = { title: 'Lead', employer_group: 'g' };
    const name = { company: 'Acme', employer_group: 'g' };
    expect(withoutBare([name, nameless])).toEqual([name, nameless]);
    expect(withoutBare([name, lead, { ...name, company: 'Acme Inc.' }])).toEqual([lead]);
    expect(withoutBare([name, { ...name }])).toEqual([name]);
  });
});

describe('names are compared as the server compares them', () => {
  it('for the key itself', async () => {
    const { nameKey } = await import('./experience-rules');
    expect(nameKey('The Acme Co., Ltd.')).toBe('acme');
    expect(nameKey('Café Ünal')).toBe(nameKey('cafe unal'));
    expect(nameKey('Smith & Sons')).toBe(nameKey('Smith and Sons'));
    expect(new Set(['C', 'C++', 'C#'].map(nameKey)).size).toBe(3);
    expect(nameKey(undefined)).toBe('');
  });
});
