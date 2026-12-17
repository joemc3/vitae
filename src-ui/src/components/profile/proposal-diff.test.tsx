import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import { ProfileDiffView } from '@/components/profile/proposal-diff';
import { diffProfile, norm } from '@/lib/refine-diff';
import type { ProfileData } from '@/types/api';

afterEach(cleanup);

const show = (now: ProfileData, sections: Record<string, unknown>) =>
  render(<ProfileDiffView diff={diffProfile(now, sections)} other="Proposed" otherName="the proposal" />);
const award = (title: string, extra: Record<string, unknown> = {}) => ({ title, issuer: 'Fabrikam', ...extra });

describe('where an entry goes, and which one it is', () => {
  const now = { awards: [award('Prize A'), award('Prize B')] } as ProfileData;

  it('says the place of an added entry in the proposal', () => {
    show(now, { awards: [award('Prize C'), award('Prize A'), award('Prize B')] });
    expect(screen.getByText('Place 1 of 3 in the proposal.')).toBeInTheDocument();
  });

  it('gives both places for an entry that is changed and moved', () => {
    show(now, { awards: [award('Prize B'), award('Prize A', { issuer: 'Contoso' })] });
    const rows = screen.getAllByRole('listitem');
    const changed = rows.find((r) => r.getAttribute('data-row') === 'changed')!;
    expect(within(changed).getByText('Also in another place in the list: 1 now, 2 in the proposal.')).toBeInTheDocument();
  });

  it('tells two entries of one name apart by their dates, and by their place when the dates are alike', () => {
    const jobs = [
      { company: 'Acme', title: 'Engineer', start_date: '2019', end_date: '2021', highlights: ['a'] },
      { company: 'Acme', title: 'Engineer', start_date: '2012', end_date: '2014', highlights: ['b'] },
    ];
    show({ experience: jobs } as ProfileData, { experience: [{ ...jobs[0], highlights: ['a', 'new'] }, jobs[1]] });
    expect(screen.getByText('(2019 – 2021)')).toBeInTheDocument();
    cleanup();
    const alike = jobs.map((j) => ({ ...j, start_date: '2019', end_date: '2021' }));
    show({ experience: alike } as ProfileData, { experience: [alike[0], { ...alike[1], highlights: ['b', 'new'] }] });
    expect(screen.getByText('(number 2 in your profile now)')).toBeInTheDocument();
  });
});

// A small seeded generator, so a failure can be run again.
function random(seed: number) {
  let x = seed;
  return () => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return ((x >>> 0) % 1_000_000) / 1_000_000;
  };
}

describe('what is on the page says all there is to say', () => {
  it('shows two different proposals for the same profile differently, twins, order and added entries included', () => {
    const rnd = random(31);
    const pick = <T,>(list: T[]) => list[Math.floor(rnd() * list.length)];
    const entry = () => ({
      company: pick(['Acme', 'Acme', 'Globex']),
      title: pick(['Engineer', 'Engineer', 'Analyst']),
      start_date: pick(['2012', '2015', '2019', '2019']),
      end_date: pick(['2014', '2017', '2021', '2021']),
      highlights: pick([['a'], ['a'], ['b'], []]),
    });
    const list = () => Array.from({ length: 1 + Math.floor(rnd() * 4) }, entry);
    const propose = (now: ReturnType<typeof entry>[]) => {
      const next = structuredClone(now);
      for (let n = Math.floor(rnd() * 4); n > 0; n--) {
        const kind = pick(['add', 'drop', 'swap', 'edit']);
        const at = Math.floor(rnd() * (next.length + 1));
        if (kind === 'add') next.splice(at, 0, entry());
        else if (kind === 'drop' && next.length > 1) next.splice(at % next.length, 1);
        else if (kind === 'swap' && next.length > 1) next.reverse();
        else if (next.length) next[at % next.length].highlights = pick([['x'], ['a', 'y'], []]);
      }
      return next;
    };
    let compared = 0;
    for (let i = 0; i < 600; i++) {
      const now = list();
      let a = propose(now);
      // Half the time the second is the first with one entry in another place, or one edited.
      let b = propose(now);
      if (rnd() < 0.5 && a.length > 1) {
        b = structuredClone(a);
        const [moved] = b.splice(Math.floor(rnd() * b.length), 1);
        b.splice(Math.floor(rnd() * (b.length + 1)), 0, moved);
      } else if (rnd() < 0.5) {
        b = structuredClone(a);
        b[Math.floor(rnd() * b.length)].highlights = pick([['x'], ['y', 'z']]);
      }
      if (rnd() < 0.3 && b.length > 1) {
        // Edited and moved at once.
        const [one] = b.splice(Math.floor(rnd() * b.length), 1);
        one.highlights = pick([['x'], ['y', 'z']]);
        b.splice(Math.floor(rnd() * (b.length + 1)), 0, one);
      }
      // And pairs that differ in one thing only: which entry was edited, where an edited one was put,
      // where an added one was put.
      if (i % 4 === 1 && now.length > 1) {
        const edit = (k: number) => now.map((e, n) => (n === k ? { ...e, highlights: ['x'] } : e));
        [a, b] = [edit(0), edit(now.length - 1)];
      } else if (i % 4 === 2 && now.length > 1) {
        const put = (at: number) => {
          const rest = now.slice(1);
          rest.splice(at, 0, { ...now[0], highlights: ['x'] });
          return rest;
        };
        [a, b] = [put(0), put(now.length - 1)];
      } else if (i % 4 === 3) {
        const extra = { ...now[0], title: 'Founder', highlights: ['x'] };
        const put = (at: number) => [...now.slice(0, at), extra, ...now.slice(at)];
        [a, b] = [put(0), put(now.length)];
      }
      if (JSON.stringify(norm(a)) === JSON.stringify(norm(b))) continue;
      const html = (proposal: unknown) => {
        const { container } = show({ experience: now } as ProfileData, { experience: proposal });
        const out = container.innerHTML;
        cleanup();
        return out;
      };
      expect(html(a), JSON.stringify({ now, a, b })).not.toBe(html(b));
      compared++;
    }
    expect(compared).toBeGreaterThan(300);
  });
});
