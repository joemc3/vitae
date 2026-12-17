import { describe, expect, it } from 'vitest';
import {
  diffLines,
  diffProfile,
  diffSection,
  diffWords,
  norm,
  pairEntries,
  rebuild,
  rowsOf,
  sameValue,
  type Seg,
} from '@/lib/refine-diff';
import { FULL } from '@/test/profile-fixture';

const side = (segs: Seg[], which: 'del' | 'ins') =>
  segs
    .filter((s) => s.kind === 'same' || s.kind === which)
    .map((s) => s.text)
    .join('');

// A small seeded generator, so a failure can be run again.
function random(seed: number) {
  let x = seed || 1;
  return () => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return ((x >>> 0) % 1_000_000) / 1_000_000;
  };
}

describe('diffWords', () => {
  it('marks only the words that changed, and gives both texts back', () => {
    const segs = diffWords('Led a team of five engineers', 'Led a team of eight engineers');
    expect(segs).toEqual([
      { kind: 'same', text: 'Led a team of ' },
      { kind: 'del', text: 'five' },
      { kind: 'ins', text: 'eight' },
      { kind: 'same', text: ' engineers' },
    ]);
  });

  it('joins a change with the space between two changed words, so old reads against new', () => {
    const segs = diffWords('red green blue', 'cyan magenta blue');
    expect(segs.filter((s) => s.kind !== 'same')).toEqual([
      { kind: 'del', text: 'red green' },
      { kind: 'ins', text: 'cyan magenta' },
    ]);
  });

  it('handles an empty side', () => {
    expect(diffWords('', 'new text')).toEqual([{ kind: 'ins', text: 'new text' }]);
    expect(diffWords('old text', '')).toEqual([{ kind: 'del', text: 'old text' }]);
    expect(diffWords('', '')).toEqual([]);
  });

  it('always gives both texts back, for any pair of texts', () => {
    const rnd = random(7);
    const words = ['alpha', 'beta', 'gamma', 'delta', 'tide', 'harbour', 'queue', 'a', 'the'];
    const text = () =>
      Array.from({ length: Math.floor(rnd() * 14) }, () => words[Math.floor(rnd() * words.length)]).join(
        rnd() < 0.2 ? '  ' : ' '
      );
    for (let i = 0; i < 300; i++) {
      const a = text();
      const b = text();
      const segs = diffWords(a, b);
      expect(side(segs, 'del')).toBe(a);
      expect(side(segs, 'ins')).toBe(b);
    }
  });

  it('stays quick on a long summary, edited here and there and rewritten whole', () => {
    const rnd = random(11);
    const vocab = Array.from({ length: 400 }, (_, i) => `word${i}`);
    const a = Array.from({ length: 4000 }, () => vocab[Math.floor(rnd() * vocab.length)]);
    const edited = [...a];
    for (let i = 0; i < 40; i++) edited[Math.floor(rnd() * edited.length)] = `changed${i}`;
    const rewritten = Array.from({ length: 4000 }, () => vocab[Math.floor(rnd() * vocab.length)]);

    for (const b of [edited, rewritten]) {
      const started = performance.now();
      const segs = diffWords(a.join(' '), b.join(' '));
      expect(performance.now() - started).toBeLessThan(1500);
      expect(side(segs, 'del')).toBe(a.join(' '));
      expect(side(segs, 'ins')).toBe(b.join(' '));
    }
  });
});

describe('diffLines', () => {
  it('keeps, removes, adds and rewords lines', () => {
    const lines = diffLines(
      ['Cut order latency by half', 'Trained eight engineers', 'Ran the pager'],
      ['Cut order latency by 60 percent', 'Ran the pager', 'Wrote the runbook']
    );
    expect(lines.map((l) => l.kind)).toEqual(['change', 'del', 'same', 'ins']);
    expect(lines[0].segs?.some((s) => s.kind === 'ins' && s.text.includes('60'))).toBe(true);
  });
});

describe('equality', () => {
  it('counts a missing value, null, a blank and an empty list as one and the same', () => {
    expect(sameValue(undefined, null)).toBe(true);
    expect(sameValue('', null)).toBe(true);
    expect(sameValue('  ', undefined)).toBe(true);
    expect(sameValue([], null)).toBe(true);
    expect(sameValue({ a: '' }, {})).toBe(true);
    expect(sameValue('a', 'a ')).toBe(false);
    expect(sameValue(false, null)).toBe(true); // as the server counts it
    expect(sameValue(true, null)).toBe(false);
    expect(sameValue(['a', '', null], ['a'])).toBe(true);
    expect(sameValue([''], undefined)).toBe(true);
    expect(sameValue(['a'], ['a', 'b'])).toBe(false);
  });
});

const job = (company: string, title: string, start: string, more: Record<string, unknown> = {}) => ({
  company,
  title,
  start_date: start,
  end_date: null,
  current: false,
  description: null,
  highlights: [],
  ...more,
});

describe('pairing entries', () => {
  it('pairs what is equal first, then what is named alike, then what reads alike, then place', () => {
    const olds = [
      job('Northwind Traders', 'Staff Engineer', '2015-01', { description: 'Ran the ordering platform.' }),
      job('Contoso Ltd', 'Director', '2019-02'),
      job('Fabrikam', 'Intern', '2010', { description: 'Built the tide tables for the harbour.' }),
      job('Old Shop', 'Clerk', '2001'),
    ];
    const news = [
      job('Contoso Ltd', 'Director', '2019-02'), // equal
      job('Northwind Traders', 'Staff Engineer', '2015-01', { description: 'Ran and grew the ordering platform.' }), // named alike
      job('Fabrikam Inc', 'Intern', '2010', { description: 'Built the tide tables for the harbour and the river.' }), // reads alike
      job('New Co', 'Lead', '2024'),
    ];
    // New Co is nobody's: Old Shop has gone, and the lists are as long as one another, so by
    // place they pair (a company renamed).
    expect(pairEntries('experience', olds, news)).toEqual([1, 0, 2, 3]);
  });

  it('does not pair by place when the lists differ in length', () => {
    const olds = [job('A', 'x', '2001'), job('B', 'y', '2002')];
    const news = [job('Q', 'z', '2020')];
    expect(pairEntries('experience', olds, news)).toEqual([-1]);
  });

  it('uses every old entry once, also among equal ones', () => {
    const e = job('Same Co', 'Same Title', '2020');
    expect(pairEntries('experience', [e, e], [e, e, e])).toEqual([0, 1, -1]);
  });

  it('tells one entry of a company from another by start date', () => {
    const olds = [job('Contoso', 'Engineer', '2010', { description: 'one' }), job('Contoso', 'Engineer', '2016', { description: 'two' })];
    const news = [job('Contoso', 'Engineer', '2016', { description: 'two, reworded' }), job('Contoso', 'Engineer', '2010', { description: 'one, reworded' })];
    expect(pairEntries('experience', olds, news)).toEqual([1, 0]);
  });

  it('stays quick with fifty positions', () => {
    const olds = Array.from({ length: 50 }, (_, i) => job(`Company ${i}`, `Role ${i}`, `${1980 + i}`, { description: `Did thing number ${i} with care` }));
    const news = olds.map((e, i) => ({ ...e, description: `Did thing number ${i} with great care`, company: i % 2 ? `Company ${i} Inc` : e.company }));
    const started = performance.now();
    const diff = diffSection('experience', olds, news);
    expect(performance.now() - started).toBeLessThan(1500);
    expect(diff.pairs.every((p) => p.kind === 'changed')).toBe(true);
    expect(diff.removed).toEqual([]);
  });
});

describe('diffSection', () => {
  const olds = [
    job('Northwind Traders', 'Staff Engineer', '2015-01', { description: 'Ran the ordering platform.', employer_group: 'g1' }),
    job('Contoso Ltd', 'Director', '2019-02'),
    job('Fabrikam', 'Intern', '2010'),
    job('Tailspin', 'Analyst', '2008'),
  ];

  it('says added, removed, changed and moved, and counts what is unchanged', () => {
    const news = [
      olds[1],
      { ...olds[0], description: 'Ran and grew the ordering platform.', employer_group: null }, // changed, grouping removed, moved down
      olds[2],
      job('Wingtip', 'Founder', '2024'), // added
      job('Hooli', 'Advisor', '2025'), // added
      // Tailspin removed
    ];
    const diff = diffSection('experience', olds, news);
    expect(diff.pairs.map((p) => p.kind)).toEqual(['same', 'changed', 'same', 'added', 'added']);
    expect(diff.pairs[1].moved).toBe(true);
    expect(diff.removed.map((r) => r.entry.company)).toEqual(['Tailspin']);
    expect(diff.unchanged).toBe(2);
    const changed = diff.pairs[1];
    expect(changed.changes.map((c) => c.field)).toEqual(['description', 'employer_group']);
    expect(changed.changes[1].sentence).toBe('The grouping you set by hand is removed.');
    expect(rowsOf(diff).map((r) => r.type)).toEqual(['changed', 'removed', 'added', 'added']);
  });

  it('says moved for an entry that only changed its place', () => {
    const diff = diffSection('experience', olds, [olds[1], olds[0], olds[2], olds[3]]);
    expect(diff.pairs.map((p) => p.kind)).toEqual(['same', 'moved', 'same', 'same']);
    expect(rowsOf(diff).map((r) => r.type)).toEqual(['moved']);
    expect(diff.unchanged).toBe(3);
  });

  it('says when a grouping changes, and compares fields it has no name for', () => {
    const diff = diffSection(
      'experience',
      [{ ...olds[0], employer_group: 'g1', badge: 'old' }],
      [{ ...olds[0], employer_group: 'g2', badge: 'new' }]
    );
    const [group, badge] = [diff.pairs[0].changes.find((c) => c.field === 'employer_group'), diff.pairs[0].changes.find((c) => c.field === 'badge')];
    expect(group?.sentence).toBe('The grouping you set by hand changes.');
    expect(badge?.label).toBe('Badge');
  });

  it('compares basics field by field and never the photo address', () => {
    const diff = diffSection(
      'basics',
      { name: 'Jane Q. Example', summary: 'Builds systems.', photo: 'profile-photo/a.png' },
      { name: 'Jane Q. Example', summary: 'Builds dependable systems.', phone: '+1 555 0100', photo: 'profile-photo/b.png' }
    );
    expect(diff.changes.map((c) => c.field)).toEqual(['phone', 'summary']);
  });

  it('is not changed by a false against nothing, in a list entry either', () => {
    expect(diffSection('experience', [{ company: 'A', current: false }], [{ company: 'A' }]).changed).toBe(false);
  });

  it('is not changed by a blank against nothing', () => {
    expect(diffSection('basics', { name: 'A', phone: '' }, { name: 'A' }).changed).toBe(false);
    expect(diffSection('awards', null, []).changed).toBe(false);
  });

  it('takes a list emptied as all removed', () => {
    const diff = diffSection('awards', FULL.awards, []);
    expect(diff.removed).toHaveLength(1);
    expect(diff.changed).toBe(true);
  });
});

describe('diffProfile', () => {
  it('names the sections that did not change and drops a section that only looks different', () => {
    const diff = diffProfile(FULL, {
      basics: { ...FULL.basics, summary: 'Builds very dependable systems.' },
      awards: FULL.awards,
    });
    expect(diff.sections.map((s) => s.key)).toEqual(['basics']);
    expect(diff.unchanged).toContain('Awards');
    expect(diff.unchanged).toContain('Skills');
    expect(diff.unchanged).not.toContain('Basics');
  });
});

// ------------------------------------------------------------ everything is shown

const WORDS = ['tide', 'harbour', 'queue', 'ship', 'lantern', 'Northwind', 'Contoso', 'ledger', 'pier', 'chart'];

function randomEntry(rnd: () => number, i: number) {
  const pick = () => WORDS[Math.floor(rnd() * WORDS.length)];
  const maybe = (v: unknown) => (rnd() < 0.2 ? (rnd() < 0.5 ? null : '') : v);
  const phrase = () => Array.from({ length: 1 + Math.floor(rnd() * 6) }, pick).join(' ');
  return {
    company: maybe(`${pick()} ${i % 4}`),
    title: maybe(phrase()),
    start_date: maybe(`${2000 + Math.floor(rnd() * 20)}`),
    end_date: maybe(`${2000 + Math.floor(rnd() * 20)}`),
    current: rnd() < 0.3 ? true : rnd() < 0.5 ? false : null,
    description: maybe(phrase() + ' ' + phrase()),
    highlights: rnd() < 0.2 ? [] : Array.from({ length: Math.floor(rnd() * 4) }, phrase),
    ...(rnd() < 0.25 && { employer_group: `group-${Math.floor(rnd() * 3)}` }),
    ...(rnd() < 0.1 && { odd: phrase() }),
  };
}

function mutate(rnd: () => number, list: Record<string, unknown>[]) {
  const next = list.map((e) => ({ ...e }));
  const steps = Math.floor(rnd() * 5);
  for (let s = 0; s < steps; s++) {
    const r = rnd();
    if (r < 0.2 && next.length) next.splice(Math.floor(rnd() * next.length), 1);
    else if (r < 0.4) next.splice(Math.floor(rnd() * (next.length + 1)), 0, randomEntry(rnd, 90 + s));
    else if (r < 0.55 && next.length > 1) {
      const [e] = next.splice(Math.floor(rnd() * next.length), 1);
      next.splice(Math.floor(rnd() * (next.length + 1)), 0, e);
    } else if (r < 0.65 && next.length) next.push({ ...next[Math.floor(rnd() * next.length)] });
    else if (next.length) {
      const e = next[Math.floor(rnd() * next.length)];
      const field = ['title', 'description', 'highlights', 'current', 'employer_group', 'company', 'extra'][Math.floor(rnd() * 7)];
      const fresh = randomEntry(rnd, 50) as Record<string, unknown>;
      if (rnd() < 0.3) delete e[field];
      else e[field] = fresh[field] ?? 'extra value';
    }
  }
  return next;
}

describe('nothing that Accept would change is missing from what is shown', () => {
  it('rebuilds the proposed list from the old one and the differences shown, for many pairs', () => {
    const rnd = random(2026);
    for (let i = 0; i < 400; i++) {
      const old = Array.from({ length: Math.floor(rnd() * 8) }, (_, n) => randomEntry(rnd, n));
      // Some pairs are related by a few edits, some are unrelated lists.
      const proposed = rnd() < 0.8 ? mutate(rnd, old) : Array.from({ length: Math.floor(rnd() * 8) }, (_, n) => randomEntry(rnd, 30 + n));
      const diff = diffSection('experience', old, proposed);
      expect(JSON.stringify(norm(rebuild(diff, old)))).toBe(JSON.stringify(norm(proposed)));
      // Every old entry is either kept in some pair or listed as removed, once.
      const kept = diff.pairs.flatMap((p) => (p.oldIndex === null ? [] : [p.oldIndex]));
      expect([...kept, ...diff.removed.map((r) => r.oldIndex)].sort((a, b) => a - b)).toEqual(old.map((_, n) => n));
      // "Changed" is said exactly when something differs.
      expect(diff.changed).toBe(!sameValue(old, proposed) || diff.pairs.some((p) => p.moved));
    }
  });

  it('does the same for basics, with fields the app does not know', () => {
    const rnd = random(5);
    for (let i = 0; i < 200; i++) {
      const old = randomEntry(rnd, 1);
      const proposed = rnd() < 0.7 ? mutate(rnd, [old])[0] ?? {} : randomEntry(rnd, 2);
      const diff = diffSection('basics', old, proposed);
      expect(JSON.stringify(norm(rebuild(diff, old)))).toBe(JSON.stringify(norm(proposed)));
      expect(diff.changed).toBe(!sameValue(old, proposed));
    }
  });
});

describe('a grouping set by hand, when a company is renamed', () => {
  const grouped = (company: string, group: string | null, extra = {}) => ({ company, title: 'Engineer', start_date: '2019', employer_group: group, ...extra });
  const sentenceOf = (now: unknown[], proposed: unknown[]) =>
    diffSection('experience', now, proposed).pairs.flatMap((p) => p.changes.filter((c) => c.type === 'group').map((c) => c.sentence));

  it('says it stays grouped with other positions when the company changes and the group is the same', () => {
    const now = [grouped('Harbor Light', 'g'), grouped('Contoso', 'g', { title: 'Advisor' })];
    const proposed = [grouped('Harbor Light Group', 'g'), grouped('Contoso', 'g', { title: 'Advisor' })];
    expect(sentenceOf(now, proposed)).toEqual(['It stays grouped by hand with other positions.']);
  });

  it('says nothing when no other proposed position has the group, or the company is not what changed', () => {
    const now = [grouped('Harbor Light', 'g'), grouped('Contoso', 'g')];
    expect(sentenceOf(now, [grouped('Newco', 'g')])).toEqual([]);
    expect(sentenceOf(now, [grouped('Harbor Light', 'g', { title: 'Director' }), grouped('Contoso', 'g')])).toEqual([]);
    expect(sentenceOf([grouped('Harbor Light', ' ')], [grouped('Newco', ' '), grouped('Contoso', ' ')])).toEqual([]);
  });

  it('does not by itself make an entry changed', () => {
    const same = [grouped('Harbor Light', 'g'), grouped('Contoso', 'g')];
    expect(diffSection('experience', same, structuredClone(same)).changed).toBe(false);
  });
});
