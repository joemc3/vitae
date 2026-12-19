import { describe, expect, it } from 'vitest';
import {
  addEntry, addField, addLine, itemOf, missingFields, move, nearestText, placeOf, redo, remove, setText, settle, splitLine,
  startDraft, undo, type DraftState,
} from './draft';
import { RESUME_SHAPE as shape } from './resume-shape';

const content = () => ({
  basics: { name: 'Ada Lovelace' },
  summary: 'Hello',
  experience: [
    { company: 'Acme', title: 'Dev', bullets: ['one', 'two', 'three'] },
    { company: 'Beta', bullets: ['x'] },
  ],
  awards: [{ title: 'First' }, { title: 'Second' }, { title: 'Third' }],
  languages: [{ language: 'English' }],
});
const fresh = (c: unknown = content()): DraftState => startDraft(shape, { content: c, revision: 1 });

// An operation is one step, clears redo, and undo then redo gives back exactly the same content.
function oneStep(s: DraftState, r: { state: DraftState }) {
  expect(r.state.undo).toHaveLength(s.undo.length + 1);
  expect(r.state.redo).toEqual([]);
  const back = undo(r.state);
  expect(back.now).toEqual(s.now);
  expect(redo(back).now).toEqual(r.state.now);
  expect(s.now).toEqual(content());
}

describe('splitLine', () => {
  it('splits in the middle, at the start, at the end and around a selection', () => {
    const s = fresh();
    const mid = splitLine(s, 'experience.0.bullets.1', 1, 1);
    expect((mid.state.now as ReturnType<typeof content>).experience[0].bullets).toEqual(['one', 't', 'wo', 'three']);
    expect(mid.focus).toEqual({ path: 'experience.0.bullets.2', at: 0 });
    oneStep(s, mid);
    const start = splitLine(s, 'experience.0.bullets.0', 0, 0);
    expect((start.state.now as ReturnType<typeof content>).experience[0].bullets.slice(0, 3)).toEqual(['', 'one', 'two']);
    const end = splitLine(s, 'experience.0.bullets.2', 5, 5);
    expect((end.state.now as ReturnType<typeof content>).experience[0].bullets).toEqual(['one', 'two', 'three', '']);
    expect(end.focus).toEqual({ path: 'experience.0.bullets.3', at: 0 });
    const sel = splitLine(s, 'experience.0.bullets.2', 1, 3);
    expect((sel.state.now as ReturnType<typeof content>).experience[0].bullets[2]).toBe('t');
    expect((sel.state.now as ReturnType<typeof content>).experience[0].bullets[3]).toBe('ee');
  });

  it('does nothing in an empty line, a text that is no line, or a path that does not fit', () => {
    const e = setText(fresh(), ['experience.0.bullets.0'], '', { time: 1 });
    expect(splitLine(e, 'experience.0.bullets.0', 0, 0).state).toBe(e);
    const s = fresh();
    for (const p of ['summary', 'experience.0.title', 'experience.9.bullets.0', 'experience.0.bullets.9', 'nope.1']) {
      const r = splitLine(s, p, 0, 0);
      expect(r.state).toBe(s);
      expect(r.focus).toBeNull();
    }
  });

  it('ends the typing step and clears redo', () => {
    let s = setText(fresh(), ['summary'], 'Hello!', { time: 1 });
    s = undo(s);
    expect(s.redo).toHaveLength(1);
    const r = splitLine(s, 'experience.0.bullets.0', 1, 1);
    expect(r.state.redo).toEqual([]);
    expect(r.state.stepKey).toBeNull();
  });
});

describe('addLine', () => {
  it('adds an empty line below the first, a middle and the last line, and in a skills list', () => {
    const s = fresh();
    for (const [j, expected] of [[0, ['one', '', 'two', 'three']], [1, ['one', 'two', '', 'three']], [2, ['one', 'two', 'three', '']]] as const) {
      const r = addLine(s, `experience.0.bullets.${j}`);
      expect((r.state.now as ReturnType<typeof content>).experience[0].bullets).toEqual(expected);
      expect(r.focus).toEqual({ path: `experience.0.bullets.${j + 1}`, at: 0 });
      oneStep(s, r);
    }
    const only = addLine(s, 'experience.1.bullets.0');
    expect((only.state.now as ReturnType<typeof content>).experience[1].bullets).toEqual(['x', '']);
  });

  it('does nothing for a path that is not a line', () => {
    const s = fresh();
    expect(addLine(s, 'experience.0').state).toBe(s);
    expect(addLine(s, 'experience.0.bullets.7').state).toBe(s);
  });
});

describe('addEntry', () => {
  it('adds an empty entry below the first, a middle and the last entry of every list section', () => {
    const s = fresh();
    const names = ['First', 'Second', 'Third'];
    for (let i = 0; i < 3; i++) {
      const r = addEntry(s, `awards.${i}`);
      const list = (r.state.now as ReturnType<typeof content>).awards;
      expect(list.map((a) => a.title)).toEqual([...names.slice(0, i + 1), '', ...names.slice(i + 1)]);
      expect(list[i + 1]).toEqual({ title: '', issuer: '', date: '' });
      expect(r.focus).toEqual({ path: `awards.${i + 1}.title`, at: 0 });
      oneStep(s, r);
    }
    const exp = addEntry(s, 'experience.0');
    expect((exp.state.now as ReturnType<typeof content>).experience[1]).toEqual({ company: '', title: '', start_date: '', end_date: '', bullets: [''] });
    expect(exp.focus).toEqual({ path: 'experience.1.title', at: 0 });
    const only = addEntry(s, 'languages.0');
    expect((only.state.now as ReturnType<typeof content>).languages).toHaveLength(2);
  });

  it('makes the first entry of a section that has none, and the text of a text section', () => {
    const s = fresh();
    const first = addEntry(s, 'projects');
    expect((first.state.now as Record<string, unknown>).projects).toEqual([{ name: '', description: '', technologies: [''] }]);
    expect(first.focus).toEqual({ path: 'projects.0.name', at: 0 });
    oneStep(s, first);
    const noSummary = fresh({ experience: [] });
    const text = addEntry(noSummary, 'summary');
    expect((text.state.now as Record<string, unknown>).summary).toBe('');
    expect(text.focus).toEqual({ path: 'summary', at: 0 });
    // a text that is there is not made again
    expect(addEntry(s, 'summary').state).toBe(s);
    expect(addEntry(s, 'basics').state).toBe(s);
    expect(addEntry(s, 'awards.9').state).toBe(s);
    expect(addEntry(s, 'experience.0.bullets.0').state).toBe(s);
  });
});

describe('addField and missingFields', () => {
  it('offers text fields that are missing and lines fields that are missing or empty, never flags or groups', () => {
    const c = { basics: { name: 'A' }, experience: [{ company: 'Acme', employer_group: 'g', bullets: [] }] };
    expect(missingFields(shape, c, 'basics')).toEqual(['title', 'email', 'phone', 'location', 'linkedin', 'website']);
    expect(missingFields(shape, c, 'experience.0')).toEqual(['title', 'start_date', 'end_date', 'bullets']);
    expect(missingFields(shape, { experience: [{ company: 'A', title: '', bullets: ['x'] }] }, 'experience.0'))
      .toEqual(['start_date', 'end_date']);
    expect(missingFields(shape, c, 'experience.4')).toEqual([]);
    expect(missingFields(shape, c, 'summary')).toEqual([]);
    expect(missingFields(shape, {}, 'basics')).toContain('name');
  });

  it('makes a field there and puts the cursor in it, in one step', () => {
    const s = fresh();
    const r = addField(s, 'basics', 'phone');
    expect((r.state.now as ReturnType<typeof content>).basics).toEqual({ name: 'Ada Lovelace', phone: '' });
    expect(r.focus).toEqual({ path: 'basics.phone', at: 0 });
    oneStep(s, r);
    const dates = addField(s, 'experience.1', 'start_date');
    expect((dates.state.now as ReturnType<typeof content>).experience[1]).toMatchObject({ start_date: '' });
    expect(dates.focus).toEqual({ path: 'experience.1.start_date', at: 0 });
    const noLines = fresh({ experience: [{ company: 'A', bullets: [] }] });
    const l = addField(noLines, 'experience.0', 'bullets');
    expect((l.state.now as { experience: { bullets: string[] }[] }).experience[0].bullets).toEqual(['']);
    expect(l.focus).toEqual({ path: 'experience.0.bullets.0', at: 0 });
    const noBasics = fresh({});
    expect((addField(noBasics, 'basics', 'name').state.now as Record<string, unknown>).basics).toEqual({ name: '' });
  });

  it('does nothing for a field that is there, an unknown field or a field of another kind', () => {
    const s = fresh();
    for (const [p, f] of [['basics', 'name'], ['experience.0', 'title'], ['experience.0', 'employer_group'], ['experience.0', 'nope'], ['experience.0.bullets.0', 'x'], ['experience.9', 'title']] as const) {
      expect(addField(s, p, f).state).toBe(s);
    }
    // an empty text is only gone to
    const e = fresh({ basics: { name: '' } });
    const r = addField(e, 'basics', 'name');
    expect(r.state).toBe(e);
    expect(r.focus).toEqual({ path: 'basics.name', at: 0 });
  });
});

describe('move', () => {
  it('moves a line up and down, first and last cannot', () => {
    const s = fresh();
    const down = move(s, 'experience.0.bullets.0', 1, { path: 'experience.0.bullets.0', at: 2 });
    expect((down.state.now as ReturnType<typeof content>).experience[0].bullets).toEqual(['two', 'one', 'three']);
    expect(down.focus).toEqual({ path: 'experience.0.bullets.1', at: 2 });
    oneStep(s, down);
    const up = move(s, 'experience.0.bullets.2', -1);
    expect((up.state.now as ReturnType<typeof content>).experience[0].bullets).toEqual(['one', 'three', 'two']);
    expect(up.focus).toEqual({ path: 'experience.0.bullets.1', at: 'end' });
    expect(move(s, 'experience.0.bullets.0', -1).state).toBe(s);
    expect(move(s, 'experience.0.bullets.2', 1).state).toBe(s);
    expect(move(s, 'experience.1.bullets.0', 1).state).toBe(s);
  });

  it('moves an entry, the cursor following its text, and the first and last cannot', () => {
    const s = fresh();
    const r = move(s, 'awards.1', 1, { path: 'awards.1.title', at: 3 });
    expect((r.state.now as ReturnType<typeof content>).awards.map((a) => a.title)).toEqual(['First', 'Third', 'Second']);
    expect(r.focus).toEqual({ path: 'awards.2.title', at: 3 });
    oneStep(s, r);
    const inLine = move(s, 'experience.0', 1, { path: 'experience.0.bullets.2', at: 1 });
    expect(inLine.focus).toEqual({ path: 'experience.1.bullets.2', at: 1 });
    expect(move(s, 'awards.0', -1).state).toBe(s);
    expect(move(s, 'awards.2', 1).state).toBe(s);
    expect(move(s, 'languages.0', 1).state).toBe(s);
    expect(move(s, 'awards', 1).state).toBe(s);
    expect(move(s, 'awards.7', 1).state).toBe(s);
  });
});

describe('remove', () => {
  it('removes a line: first, middle, last, only, with the cursor in the right place', () => {
    const s = fresh();
    const first = remove(s, 'experience.0.bullets.0');
    expect((first.state.now as ReturnType<typeof content>).experience[0].bullets).toEqual(['two', 'three']);
    expect(first.focus).toEqual({ path: 'experience.0.bullets.0', at: 0 });
    oneStep(s, first);
    const mid = remove(s, 'experience.0.bullets.1');
    expect(mid.focus).toEqual({ path: 'experience.0.bullets.0', at: 'end' });
    const last = remove(s, 'experience.0.bullets.2');
    expect((last.state.now as ReturnType<typeof content>).experience[0].bullets).toEqual(['one', 'two']);
    expect(last.focus).toEqual({ path: 'experience.0.bullets.1', at: 'end' });
    const only = remove(s, 'experience.1.bullets.0');
    const e = (only.state.now as ReturnType<typeof content>).experience[1];
    expect('bullets' in e).toBe(false);
    expect(Object.values(e).includes(undefined as never)).toBe(false);
    expect(only.focus).toEqual({ path: 'experience.1.company', at: 'end' });
    oneStep(s, only);
    expect(remove(s, 'experience.0.bullets.8').state).toBe(s);
  });

  it('removes an entry: first, middle, last, only (the section goes), cursor after it', () => {
    const s = fresh();
    const first = remove(s, 'awards.0');
    expect((first.state.now as ReturnType<typeof content>).awards.map((a) => a.title)).toEqual(['Second', 'Third']);
    expect(first.focus).toEqual({ path: 'awards.0.title', at: 'end' });
    oneStep(s, first);
    expect(remove(s, 'awards.1').focus).toEqual({ path: 'awards.1.title', at: 'end' });
    expect(remove(s, 'awards.2').focus).toEqual({ path: 'awards.1.title', at: 'end' });
    const only = remove(s, 'languages.0');
    expect('languages' in (only.state.now as object)).toBe(false);
    expect(only.focus).toBeNull();
    oneStep(s, only);
    expect(remove(s, 'awards.5').state).toBe(s);
  });

  it('removes a section, and nothing for a section that is not there', () => {
    const s = fresh();
    for (const name of ['summary', 'basics', 'awards']) {
      const r = remove(s, name);
      expect(name in (r.state.now as object)).toBe(false);
      expect(r.focus).toBeNull();
      oneStep(s, r);
    }
    expect(remove(s, 'projects').state).toBe(s);
    expect(remove(s, 'nope').state).toBe(s);
  });
});

describe('after undo or redo', () => {
  it('finds the cursor text, or the nearest in its list or entry, or none', () => {
    const c = content();
    expect(nearestText(shape, c, 'experience.0.bullets.1')).toBe('experience.0.bullets.1');
    expect(nearestText(shape, c, 'experience.0.bullets.9')).toBe('experience.0.bullets.2');
    expect(nearestText(shape, { experience: [{ company: 'A' }] }, 'experience.0.bullets.0')).toBe('experience.0.company');
    expect(nearestText(shape, c, 'awards.9.title')).toBe('awards.2.title');
    expect(nearestText(shape, { summary: 'x' }, 'awards.0.title')).toBeNull();
    expect(nearestText(shape, c, 'nope.0.x')).toBeNull();
  });

  it('knows the item of a text', () => {
    expect(itemOf(shape, 'experience.0.bullets.2')).toBe('experience.0.bullets.2');
    expect(itemOf(shape, 'experience.0.title')).toBe('experience.0');
    expect(itemOf(shape, 'basics.name')).toBe('basics');
    expect(itemOf(shape, 'summary')).toBe('summary');
    expect(itemOf(shape, 'nope.1')).toBeNull();
  });
});

describe('settle', () => {
  it('writes into the same undo step as the typing', () => {
    let s = fresh({ experience: [{ company: 'Acme', employer_group: 'g1', end_date: '', current: true, bullets: ['a'] }] });
    s = setText(s, ['experience.0.end_date'], '2020-01', { time: 1 });
    const t = settle(s, ['experience.0.end_date']);
    expect(t.undo).toHaveLength(1);
    expect('current' in (t.now as { experience: object[] }).experience[0]).toBe(false);
    expect(undo(t).now).toEqual({ experience: [{ company: 'Acme', employer_group: 'g1', end_date: '', current: true, bullets: ['a'] }] });
  });
});

describe('fixes from the review', () => {
  it('followText finds an entry that moved, by what it says, and else the nearest text', async () => {
    const { followText } = await import('./draft');
    const before = { awards: [{ title: 'Aspen' }, { title: 'Beech' }] };
    const after = { awards: [{ title: 'Beech' }, { title: 'Aspen' }] };
    expect(followText(shape, before, after, 'awards.0.title')).toBe('awards.1.title');
    expect(followText(shape, before, after, 'awards.1.title')).toBe('awards.0.title');
    expect(followText(shape, before, { awards: [{ title: 'Other' }] }, 'awards.1.title')).toBe('awards.0.title');
  });

  it('puts the cursor of a new entry in the field that stands first on the page', () => {
    const s = fresh({ education: [{ institution: 'MIT', degree: 'BSc' }], experience: [{ company: 'A', title: 't' }] });
    expect(addEntry(s, 'education.0').focus).toEqual({ path: 'education.1.degree', at: 0 });
    expect(addEntry(s, 'experience.0').focus).toEqual({ path: 'experience.1.title', at: 0 });
    expect(addEntry(s, 'awards').focus).toEqual({ path: 'awards.0.title', at: 0 });
  });

  it('a position that says nothing of its own and shares a group is nothing to save; the first of a group like that stays', async () => {
    const { cleaned, sameContent } = await import('./draft');
    const base = { experience: [{ company: 'Acme', title: 'Dev', employer_group: 'g' }] };
    const added = { experience: [{ company: 'Acme', title: 'Dev', employer_group: 'g' }, { company: 'Acme', title: '', employer_group: 'g', bullets: [''] }] };
    expect(cleaned(shape, added).experience).toEqual(base.experience);
    expect(sameContent(shape, base, added)).toBe(true);
    const all = { experience: [{ company: 'Acme', employer_group: 'g' }, { company: 'Acme', employer_group: 'g' }, { company: 'Zed', employer_group: 'h' }] };
    expect(cleaned(shape, all).experience).toEqual([{ company: 'Acme', employer_group: 'g' }, { company: 'Zed', employer_group: 'h' }]);
    const alone = { experience: [{ company: 'Acme', employer_group: 'g' }, { company: 'Zed' }] };
    expect((cleaned(shape, alone).experience as unknown[]).length).toBe(2);
  });

  it('after removing a position under a shared heading the cursor is in a text that has a place', () => {
    const c = {
      experience: [
        { company: 'Acme', title: 'Lead', employer_group: 'g' },
        { company: 'Acme', title: 'Dev', employer_group: 'g' },
        { company: 'Acme', employer_group: 'g' },
      ],
    };
    const r = remove(fresh(c), 'experience.0');
    expect(r.focus?.path).toBe('experience.0.title');
    // nothing but a hidden name left: the heading's own place
    const bare = remove(fresh({ experience: [{ company: 'Acme', title: 'x', employer_group: 'g' }, { company: 'Acme', employer_group: 'g' }, { company: 'Acme', employer_group: 'g' }] }), 'experience.0');
    expect(bare.focus?.path).toBe('experience.0.company');
  });
});

describe('placeOf: where a text of the page shown is in the draft', () => {
  const content = (bullets: string[]) => ({ summary: "S", experience: [{ company: "Acme", bullets }, { company: "Birch", bullets: ["b"] }] });
  const at = (was: object, now: object, path: string) => placeOf(shape, was, now, path);
  it('follows a line past one that was added, and one that was removed', () => {
    expect(at(content(['a', 'b']), content(['a', 'new', 'b']), 'experience.0.bullets.1')).toBe('experience.0.bullets.2');
    expect(at(content(['a', 'b', 'c']), content(['a', 'c']), 'experience.0.bullets.2')).toBe('experience.0.bullets.1');
    expect(at(content(['a', 'b', 'c']), content(['a', 'c']), 'experience.0.bullets.1')).toBe(null);
  });
  it('follows an entry past one that was added, and finds other sections where they were', () => {
    const now = { summary: 'S', experience: [{ company: '' }, ...content(['a']).experience] };
    expect(at(content(['a']), now, 'experience.1.company')).toBe('experience.2.company');
    expect(at(content(['a']), now, 'summary')).toBe('summary');
  });
  it('says nothing when the text is another one by now, or two are alike', () => {
    expect(at(content(['a']), { ...content(['a']), summary: 'T' }, 'summary')).toBe(null);
    expect(at(content(['same', 'x', 'same']), content(['x', 'same', 'same']), 'experience.0.bullets.0')).toBe(null);
  });
});
