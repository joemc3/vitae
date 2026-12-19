import { describe, expect, it } from 'vitest';
import { changesBetween } from './changes';
import { RESUME_SHAPE } from './resume-shape';
import { siteShape } from './site-shape';

const diff = (a: unknown, b: unknown) => changesBetween(RESUME_SHAPE, a, b);
const job = (company: string, title: string, bullets: string[], extra = {}) => ({ company, title, bullets, ...extra });

describe('what an answer changed', () => {
  it('finds a changed text and leaves the rest', () => {
    const r = diff({ summary: 'Long text.', skills: [{ category: 'A', items: ['x'] }] }, { summary: 'Short.', skills: [{ category: 'A', items: ['x'] }] });
    expect(r).toEqual({ paths: ['summary'], removed: [] });
  });

  it('counts only the fields that differ inside a pair, and the lines that are new', () => {
    const a = { experience: [job('Moss & Co', 'Baker', ['one', 'two', 'three'])] };
    const b = { experience: [job('Moss & Co', 'Baker', ['one', 'two shorter', 'three'])] };
    expect(diff(a, b).paths).toEqual(['experience.0.bullets.1']);
  });

  it('pairs entries by what they say, and an entry that moved counts as a whole', () => {
    const a = { experience: [job('Acme', 'Cook', ['a']), job('Moss & Co', 'Baker', ['b']), job('Zed', 'Clerk', ['c'])] };
    const b = { experience: [job('Moss & Co', 'Baker', ['b2']), job('Zed', 'Clerk', ['c']), job('Acme', 'Cook', ['a'])] };
    expect(changesBetween(RESUME_SHAPE, a, b).paths.sort()).toEqual(
      ['experience.0.bullets.0', 'experience.2.bullets.0', 'experience.2.company', 'experience.2.title'].sort()
    );
  });

  it('never counts the grouping', () => {
    const a = { experience: [job('Acme', 'Cook', ['a'], { employer_group: 'g' })] };
    const b = { experience: [job('Acme', 'Cook', ['a'], { employer_group: 'h' })] };
    expect(diff(a, b)).toEqual({ paths: [], removed: [] });
  });

  it('tells what is gone in words', () => {
    const a = {
      basics: { name: 'Ann Roe', phone: '555' },
      awards: [{ title: 'Baker of the Year' }, { title: 'Other' }],
      experience: [job('Moss & Co', 'Baker', ['one', 'two', 'three'])],
      languages: [{ language: 'French' }],
    };
    const b = { basics: { name: 'Ann Roe' }, awards: [{ title: 'Other' }], experience: [job('Moss & Co', 'Baker', ['one'])] };
    expect(diff(a, b).removed).toEqual(['Phone', '2 bullets: Baker, Moss & Co', 'Award: Baker of the Year', 'Languages']);
  });

  it('cuts long names, and lists at most six', () => {
    const long = 'x'.repeat(80);
    const many = Array.from({ length: 9 }, (_, i) => ({ title: `Award ${i}` }));
    expect(diff({ awards: [{ title: long }] }, {}).removed[0]).toBe('Awards');
    expect(diff({ awards: [{ title: long }, { title: 'k' }] }, { awards: [{ title: 'k' }] }).removed[0]).toBe(`Award: ${'x'.repeat(59)}…`);
    const r = diff({ awards: many }, { awards: [{ title: 'Keep' }] }).removed;
    // Nothing in common with the one that stands in its place: it is gone, and the other is new.
    expect(r).toHaveLength(7);
    expect(r[6]).toBe('and 3 more');
  });

  it('counts a new entry as a whole', () => {
    const r = diff({ awards: [{ title: 'A' }] }, { awards: [{ title: 'A' }, { title: 'B', issuer: 'Guild' }] });
    expect(r.paths).toEqual(['awards.1.title', 'awards.1.issuer']);
  });

  it('pairs by place only what has something in common', () => {
    const unrelated = diff({ awards: [{ title: 'Baker of the Year' }] }, { awards: [{ title: 'Pilot licence' }] });
    expect(unrelated.removed).toEqual(['Award: Baker of the Year']);
    expect(unrelated.paths).toEqual(['awards.0.title']);
    const related = diff({ awards: [{ title: 'Baker of the Year' }] }, { awards: [{ title: 'Baker of the Decade' }] });
    expect(related.removed).toEqual([]);
    expect(related.paths).toEqual(['awards.0.title']);
  });

  it('names a removed entry with two texts, as the lines are', () => {
    const a = { experience: [job('Northquay Works', 'Engineer', ['x']), job('Acme', 'Cook', ['y'])] };
    expect(diff(a, { experience: [job('Acme', 'Cook', ['y'])] }).removed).toEqual(['Position: Engineer, Northquay Works']);
  });
});

describe('a field the page has no place for', () => {
  // The page prints the name and summary of the basics and the title and highlights of a position.
  const shape = siteShape({ basics: ['name', 'summary'], experience: ['title', 'highlights'] });
  const at = (a: unknown, b: unknown) => changesBetween(shape, a, b);

  it('gives no path in an entry that is shown, though its other fields do', () => {
    const a = { basics: { name: 'Ann Roe', summary: 'Old.', linkedin: 'https://a.example.com' } };
    const b = { basics: { name: 'Ann Roe', summary: 'New.', linkedin: 'https://b.example.com' } };
    expect(at(a, b)).toEqual({ paths: ['basics.summary'], removed: [] });
  });

  it('gives no path in an entry of a list, new or changed, and still tells what is gone', () => {
    const a = { experience: [{ company: 'Moss & Co', title: 'Baker', highlights: ['one'], location: 'Leeds' }] };
    const b = { experience: [{ company: 'Moss & Co', title: 'Baker', highlights: ['one'], location: 'York' }] };
    expect(at(a, b)).toEqual({ paths: [], removed: [] });
    const c = { experience: [{ company: 'Moss & Co', title: 'Baker', highlights: ['one'], location: '' }] };
    expect(at(a, c).removed).toEqual(['Location: Baker']);
    const added = { experience: [...b.experience, { company: 'Zed', title: 'Clerk', highlights: ['x'], location: 'Hull' }] };
    expect(at(b, added).paths).toEqual(['experience.1.title', 'experience.1.highlights.0']);
  });

  it('gives no path for a whole section the page does not show, and tells that it is gone', () => {
    expect(at({}, { awards: [{ title: 'Cup' }] })).toEqual({ paths: [], removed: [] });
    expect(at({ awards: [{ title: 'Cup' }] }, { awards: [] })).toEqual({ paths: [], removed: ['Awards'] });
    expect(at({ awards: [{ title: 'Cup' }] }, { awards: [{ title: 'Cup' }, { title: 'Medal' }] }).paths).toEqual([]);
  });
});
