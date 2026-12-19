import { describe, expect, it } from 'vitest';
import {
  UNDO_LIMIT, cleaned, endStep, fits, getText, hasUnsaved, isDirty, labelOf, pathOfLoc, redo, sameContent,
  sameStructure, setSections, setText, startDraft, undo,
} from './draft';
import { RESUME_SHAPE as shape } from './resume-shape';
import { placeAfterAnswer } from './draft';

const content = () => ({
  summary: 'Hello',
  experience: [
    { company: 'Acme', title: 'Dev', start_date: '2015-03', bullets: ['one', 'two', 'three'] },
    { company: 'Beta', bullets: ['x'] },
  ],
  skills: [{ category: 'Code', items: ['Go', 'Rust'] }],
});
const fresh = () => startDraft(shape, { content: content(), revision: 3 });
const T = (n: number) => ({ time: 1000 + n });

describe('getText', () => {
  it('reads texts by path and nothing else', () => {
    const c = content();
    expect(getText(c, 'summary')).toBe('Hello');
    expect(getText(c, 'experience.0.bullets.2')).toBe('three');
    expect(getText(c, 'experience.5.company')).toBeUndefined();
    expect(getText(c, 'basics.name')).toBeUndefined();
    expect(getText(c, 'experience.0')).toBeUndefined();
  });
});

describe('setText', () => {
  it('writes without touching the old content', () => {
    const s = fresh();
    const t = setText(s, ['experience.0.bullets.2'], 'THREE', T(0));
    expect(getText(t.now, 'experience.0.bullets.2')).toBe('THREE');
    expect(getText(s.now, 'experience.0.bullets.2')).toBe('three');
    expect(getText(s.base.content, 'experience.0.bullets.2')).toBe('three');
    expect(t.undo).toHaveLength(1);
  });

  it('writes one text to several paths', () => {
    const t = setText(fresh(), ['experience.0.company', 'experience.1.company'], 'Acme Inc', T(0));
    expect(getText(t.now, 'experience.0.company')).toBe('Acme Inc');
    expect(getText(t.now, 'experience.1.company')).toBe('Acme Inc');
    expect(t.undo).toHaveLength(1);
  });

  it('makes a missing object and field on the way', () => {
    const s = startDraft(shape, { content: {}, revision: 1 });
    const t = setText(s, ['basics.name'], 'Perrin', T(0));
    expect(t.now).toEqual({ basics: { name: 'Perrin' } });
    const u = setText(s, ['summary'], 'Hi', T(0));
    expect(u.now).toEqual({ summary: 'Hi' });
    const v = setText(fresh(), ['experience.1.title'], 'Lead', T(0));
    expect(getText(v.now, 'experience.1.title')).toBe('Lead');
  });

  it('ignores a path the shape does not know, an index beyond the list, and a field that is not a text', () => {
    const s = fresh();
    expect(setText(s, ['nonsense'], 'x', T(0))).toBe(s);
    expect(setText(s, ['experience.0.nope'], 'x', T(0))).toBe(s);
    expect(setText(s, ['experience.9.company'], 'x', T(0))).toBe(s);
    expect(setText(s, ['experience.0.bullets.7'], 'x', T(0))).toBe(s);
    expect(setText(s, ['experience.0.bullets'], 'x', T(0))).toBe(s);
    expect(setText(s, ['experience.0.employer_group'], 'x', T(0))).toBe(s);
    expect(setText(s, ['basics'], 'x', T(0))).toBe(s);
    expect(setText(s, ['summary.0'], 'x', T(0))).toBe(s);
  });

  it('writes the valid paths and skips the others', () => {
    const t = setText(fresh(), ['experience.0.company', 'experience.9.company'], 'Z', T(0));
    expect(getText(t.now, 'experience.0.company')).toBe('Z');
    expect(getText(t.now, 'experience.9.company')).toBeUndefined();
  });

  it('changes nothing when the text is the same', () => {
    const s = fresh();
    expect(setText(s, ['summary'], 'Hello', T(0))).toBe(s);
  });

  it('keeps an empty text, so that indexes stay', () => {
    const t = setText(fresh(), ['experience.0.bullets.1'], '', T(0));
    expect(getText(t.now, 'experience.0.bullets.1')).toBe('');
    expect((t.now as ReturnType<typeof content>).experience[0].bullets).toHaveLength(3);
  });
});

describe('steps', () => {
  it('typing in one text without a pause is one step', () => {
    let s = fresh();
    for (let i = 0; i < 6; i++) s = setText(s, ['summary'], 'Hello' + 'x'.repeat(i + 1), { time: 1000 + i * 200 });
    expect(s.undo).toHaveLength(1);
    expect(getText(undo(s).now, 'summary')).toBe('Hello');
  });

  it('a pause of more than a second starts a new step; exactly a second does not', () => {
    let s = setText(fresh(), ['summary'], 'a', { time: 0 });
    s = setText(s, ['summary'], 'ab', { time: 1000 });
    expect(s.undo).toHaveLength(1);
    s = setText(s, ['summary'], 'abc', { time: 2001 });
    expect(s.undo).toHaveLength(2);
  });

  it('another text, or the cursor leaving, starts a new step', () => {
    let s = setText(fresh(), ['summary'], 'a', T(0));
    s = setText(s, ['experience.0.company'], 'b', T(1));
    expect(s.undo).toHaveLength(2);
    s = endStep(s);
    s = setText(s, ['experience.0.company'], 'bc', T(2));
    expect(s.undo).toHaveLength(3);
  });

  it('undo and redo walk the steps, and new typing clears redo', () => {
    let s = setText(fresh(), ['summary'], 'one', T(0));
    s = endStep(setText(endStep(s), ['summary'], 'two', T(5000)));
    expect(s.undo).toHaveLength(2);
    s = undo(s);
    expect(getText(s.now, 'summary')).toBe('one');
    s = undo(s);
    expect(getText(s.now, 'summary')).toBe('Hello');
    expect(undo(s)).toBe(s);
    s = redo(redo(s));
    expect(getText(s.now, 'summary')).toBe('two');
    expect(redo(s)).toBe(s);
    s = undo(s);
    s = setText(s, ['experience.0.title'], 'New', T(9000));
    expect(s.redo).toEqual([]);
  });

  it('typing right after an undo is a new step, not part of the one undone', () => {
    let s = setText(fresh(), ['summary'], 'one', T(0));
    s = undo(s);
    s = setText(s, ['summary'], 'two', T(1));
    expect(s.undo).toHaveLength(1);
    expect(getText(undo(s).now, 'summary')).toBe('Hello');
  });

  it('keeps 200 steps at most, the newest', () => {
    let s = fresh();
    for (let i = 1; i <= UNDO_LIMIT + 30; i++) s = setText(s, [`experience.0.bullets.${i % 3}`], `t${i}`, { time: i * 5000 });
    expect(s.undo).toHaveLength(UNDO_LIMIT);
    let back = s;
    for (let i = 0; i < UNDO_LIMIT; i++) back = undo(back);
    expect(back.undo).toHaveLength(0);
    expect(back.redo).toHaveLength(UNDO_LIMIT);
  });

  it('undo still works when the base changed after a save', () => {
    let s = setText(fresh(), ['summary'], 'typed', T(0));
    s = { ...s, base: { content: s.now, revision: 4 } };
    expect(isDirty(s)).toBe(false);
    s = undo(s);
    expect(getText(s.now, 'summary')).toBe('Hello');
    expect(isDirty(s)).toBe(true);
    s = redo(s);
    expect(isDirty(s)).toBe(false);
  });
});

describe('setSections', () => {
  it('replaces whole sections in one step and ignores unknown ones', () => {
    const s = setSections(fresh(), { skills: [{ category: 'New', items: ['A'] }], summary: null, junk: 1 });
    expect(s.now).toEqual({ experience: content().experience, skills: [{ category: 'New', items: ['A'] }] });
    expect(s.undo).toHaveLength(1);
    expect(undo(s).now).toEqual(content());
  });

  it('is nothing when nothing changes', () => {
    const s = fresh();
    expect(setSections(s, { summary: 'Hello' })).toBe(s);
  });
});

describe('isDirty', () => {
  it('ignores what the server would not keep', () => {
    let s = fresh();
    expect(isDirty(s)).toBe(false);
    s = setText(s, ['summary'], '  Hello  ', T(0));
    expect(isDirty(s)).toBe(false);
    s = setText(s, ['experience.0.bullets.1'], '   ', T(1));
    expect(isDirty(s)).toBe(true);
    const e = startDraft(shape, { content: { summary: 'x', experience: [{ company: '' }], skills: [] }, revision: 1 });
    const f = { ...e, now: { summary: 'x', projects: [{ name: ' ' }], awards: [] } };
    expect(isDirty(f)).toBe(false);
  });

  it('sees a real change, a removed section and an unknown field as it should', () => {
    const s = setText(fresh(), ['summary'], 'Hello!', T(0));
    expect(isDirty(s)).toBe(true);
    expect(isDirty({ ...fresh(), now: { ...content(), mystery: 'x' } })).toBe(false);
    expect(isDirty({ ...fresh(), now: { experience: content().experience } })).toBe(true);
  });

  it('counts an unanswered save as unsaved', () => {
    const s = { ...fresh(), unanswered: content() };
    expect(isDirty(s)).toBe(false);
    expect(hasUnsaved(s)).toBe(true);
    expect(hasUnsaved(fresh())).toBe(false);
  });
});

describe('cleaned and sameContent', () => {
  it('trims, drops blank lines, empty entries and sections', () => {
    const c = cleaned(shape, {
      summary: ' x ',
      basics: { name: ' ', title: ' T ' },
      experience: [{ bullets: ['', ' a '], company: '' }, { company: ' ' }],
      awards: [{}],
    });
    expect(c).toEqual({ summary: 'x', basics: { title: 'T' }, experience: [{ bullets: ['a'] }] });
    expect(sameContent(shape, { summary: 'x ' }, { summary: ' x', awards: [] })).toBe(true);
  });
});

describe('fits', () => {
  it('accepts content of the shape and refuses the rest', () => {
    expect(fits(shape, content())).toBe(true);
    expect(fits(shape, {})).toBe(true);
    expect(fits(shape, null)).toBe(false);
    expect(fits(shape, [])).toBe(false);
    expect(fits(shape, { summary: 3 })).toBe(false);
    expect(fits(shape, { experience: {} })).toBe(false);
    expect(fits(shape, { experience: [{ bullets: 'a' }] })).toBe(false);
    expect(fits(shape, { experience: [{ bullets: [1] }] })).toBe(false);
    expect(fits(shape, { experience: ['x'] })).toBe(false);
    expect(fits(shape, { basics: [] })).toBe(false);
    expect(fits(shape, { basics: { name: 4 } })).toBe(false);
  });
});

describe('labelOf and pathOfLoc', () => {
  it('names a place in words', () => {
    expect(labelOf(shape, 'experience.0.bullets.2')).toBe('Experience 1, bullet 3');
    expect(labelOf(shape, 'experience.1.company')).toBe('Experience 2, company');
    expect(labelOf(shape, 'basics.name')).toBe('Basics, name');
    expect(labelOf(shape, 'summary')).toBe('Summary');
    expect(labelOf(shape, 'skills.0.items.1')).toBe('Skills 1, skill 2');
    expect(labelOf(shape, 'experience.3')).toBe('Experience 4');
    expect(labelOf(shape, 'experience')).toBe('Experience');
    expect(labelOf(shape, 'weird.path')).toBe('weird.path');
  });

  it('makes a path of a 422 location', () => {
    expect(pathOfLoc(shape, ['experience', 0, 'bullets', 2])).toBe('experience.0.bullets.2');
    expect(pathOfLoc(shape, ['body', 'content', 'summary'])).toBe('summary');
  });
});

describe('sameStructure', () => {
  it('compares the number of entries and of lines, a missing list being none', () => {
    const a = content();
    expect(sameStructure(shape, a, JSON.parse(JSON.stringify(a)))).toBe(true);
    expect(sameStructure(shape, { summary: 'x' }, { summary: 'y' })).toBe(true);
    expect(sameStructure(shape, a, { ...a, experience: [a.experience[0]] })).toBe(false);
    const fewer = { ...a, experience: [{ ...a.experience[0], bullets: ['one', 'two'] }, a.experience[1]] };
    expect(sameStructure(shape, a, fewer)).toBe(false);
    expect(sameStructure(shape, { skills: [] }, {})).toBe(true);
    expect(sameStructure(shape, { skills: [{ category: 'x' }] }, { skills: [{ category: 'y', items: [] }] })).toBe(true);
    expect(sameStructure(shape, { skills: [{ items: ['a'] }] }, { skills: [{}] })).toBe(false);
  });
});

describe('an entry with only a group left', () => {
  it('is no entry, as on the server', () => {
    expect(cleaned(shape, { experience: [{ employer_group: 'g' }, { company: 'A', employer_group: 'g' }] })).toEqual({
      experience: [{ company: 'A', employer_group: 'g' }],
    });
    expect(isDirty({ ...fresh(), now: { ...content(), experience: [...content().experience, { employer_group: 'x' }] } })).toBe(false);
  });
});

describe('placeAfterAnswer', () => {
  const job = (company: string, title: string, bullets: string[]) => ({ company, title, bullets });
  const at = (a: unknown, b: unknown, path: string) => placeAfterAnswer(shape, a, b, path);

  it('is the path for a summary that is there', () => {
    expect(at({ summary: 'a' }, { summary: 'b' }, 'summary')).toBe('summary');
    expect(at({ summary: 'a' }, {}, 'summary')).toBeNull();
  });

  it('is the path for a bullet that was rewritten, and for all of them', () => {
    const a = { experience: [job('A', 'x', ['one', 'two']), job('B', 'y', ['three'])] };
    const one = { experience: [job('A', 'x', ['ONE', 'two']), job('B', 'y', ['three'])] };
    expect(at(a, one, 'experience.0.bullets.0')).toBe('experience.0.bullets.0');
    const all = { experience: [job('A', 'x', ['p', 'q']), job('B', 'y', ['three'])] };
    expect(at(a, all, 'experience.0.bullets.1')).toBeNull();
  });

  it('is null for bullets reworded and put in another order', () => {
    const a = { experience: [job('Acme', 'Dev', ['Baked bread', 'Ran the shop', 'Hired staff'])] };
    const b = { experience: [job('Acme', 'Dev', ['Hired six staff', 'Baked good bread', 'Ran one shop'])] };
    for (const n of [0, 1, 2]) expect(at(a, b, `experience.0.bullets.${n}`)).toBeNull();
  });

  it('is null when the only entry that differs is another job now', () => {
    const a = { experience: [job('Acme', 'Dev', ['Baked']), job('Wend', 'Clerk', ['Filed'])] };
    const b = { experience: [job('Orchard', 'Head', ['Picked']), job('Wend', 'Clerk', ['Filed'])] };
    expect(at(a, b, 'experience.0.bullets.0')).toBeNull();
    expect(at(a, b, 'experience.0.title')).toBeNull();
    expect(at(a, b, 'experience.1.bullets.0')).toBe('experience.1.bullets.0');
  });

  it('is null for two bullets exchanged', () => {
    const a = { experience: [job('A', 'x', ['one', 'two']), job('B', 'y', ['three'])] };
    const b = { experience: [job('A', 'x', ['two', 'one']), job('B', 'y', ['three'])] };
    expect(at(a, b, 'experience.0.bullets.0')).toBeNull();
  });

  it('is null for two positions exchanged, with and without changed bullets', () => {
    const a = { experience: [job('A', 'x', ['one']), job('B', 'y', ['two'])] };
    expect(at(a, { experience: [job('B', 'y', ['two']), job('A', 'x', ['one'])] }, 'experience.0.bullets.0')).toBeNull();
    expect(at(a, { experience: [job('B', 'y', ['TWO']), job('A', 'x', ['ONE'])] }, 'experience.0.bullets.0')).toBeNull();
  });

  it('is the path for a title rewritten in one position, null for the same in two', () => {
    const a = { experience: [job('A', 'x', ['one']), job('B', 'y', ['two']), job('C', 'z', ['three'])] };
    const one = { experience: [job('A', 'X2', ['one']), job('B', 'y', ['two']), job('C', 'z', ['three'])] };
    expect(at(a, one, 'experience.0.title')).toBe('experience.0.title');
    expect(at(a, one, 'experience.0.bullets.0')).toBe('experience.0.bullets.0');
    const two = { experience: [job('A', 'X2', ['one']), job('B', 'Y2', ['two']), job('C', 'z', ['three'])] };
    expect(at(a, two, 'experience.0.title')).toBeNull();
    // A position that is the same by its names is still itself.
    expect(at(a, two, 'experience.2.bullets.0')).toBe('experience.2.bullets.0');
  });

  it('is null when two entries have the same names, unless only one differs', () => {
    const a = { experience: [job('A', 'x', ['one']), job('A', 'x', ['two'])] };
    const b = { experience: [job('A', 'x', ['TWO']), job('A', 'x', ['ONE'])] };
    expect(at(a, b, 'experience.0.bullets.0')).toBeNull();
    const c = { experience: [job('A', 'x', ['one']), job('A', 'x', ['TWO'])] };
    expect(at(a, c, 'experience.1.bullets.0')).toBe('experience.1.bullets.0');
  });

  it('is null when the lists are not the same length', () => {
    const a = { experience: [job('A', 'x', ['one'])] };
    expect(at(a, { experience: [job('A', 'x', ['one']), job('B', 'y', [])] }, 'experience.0.bullets.0')).toBeNull();
    expect(at(a, { experience: [job('A', 'x', ['one', 'two'])] }, 'experience.0.bullets.0')).toBeNull();
  });
});
