import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, within } from '@testing-library/react';
import { renderProfile } from '@/test/profile-harness';
import { fake } from '@/test/fake-api';
import type { Experience } from '@/types/api';

vi.mock('@/services/api', async () => await import('@/test/fake-api'));
vi.mock('@/components/PhotoUpload', () => ({ PhotoUpload: () => null }));
vi.mock('@/hooks/use-settings', () => ({ useApiKeyStatuses: () => ({ data: [] }) }));

const jobs: Experience[] = [
  { company: 'Initech', title: 'Engineer', start_date: '2015', end_date: '2017', description: 'Built TPS reports.', highlights: ['Cut paper use'] },
  { company: 'Globex', title: 'Analyst', start_date: '2019', current: true },
  { company: 'initech ', title: 'Senior Engineer', start_date: '2017', end_date: '2018' },
  { company: 'Initech Labs', title: 'Researcher', start_date: '2018', end_date: '2019', employer_group: 'x1' },
];
// Initech's three positions (as the server ordered them), then Globex.
const groups = [[0, 2, 3], [1]];

async function renderSection(experience = jobs, g: number[][] | null = groups) {
  fake.reset({ experience });
  fake.groups = g;
  renderProfile();
  await screen.findByText('Basics');
}
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const settle = () => act(() => new Promise((r) => setTimeout(r, 10)));
const titles = () => (fake.data.experience ?? []).map((e) => e.title);

beforeEach(() => vi.useRealTimers());

describe('Experience grouped by company', () => {
  it('shows a company of several positions under one heading, each with its own dates', async () => {
    await renderSection();
    expect(screen.getAllByText('Initech')).toHaveLength(1);
    expect(screen.getByText('Senior Engineer')).toBeInTheDocument();
    expect(screen.getByText('2017 – 2018')).toBeInTheDocument();
    expect(screen.getByText('2015 – 2017')).toBeInTheDocument();
    expect(screen.getByText('Built TPS reports.')).toBeInTheDocument();
    expect(screen.getByText('Cut paper use')).toBeInTheDocument();
    // Same name apart from case and spaces: not repeated. A different name is shown.
    expect(screen.getByText('Initech Labs · 2018 – 2019')).toBeInTheDocument();
    expect(screen.queryByText('initech · 2017 – 2018')).toBeNull();
  });

  it('does not repeat the name in another spelling: the server judged it one company', async () => {
    await renderSection([{ company: 'Initech, Inc.', title: 'Lead', start_date: '2019' }, { company: 'Initech', title: 'Junior', start_date: '2015' }], [[0, 1]]);
    expect(screen.getByText('Initech, Inc.')).toBeInTheDocument();
    expect(screen.queryByText(/Initech · /)).toBeNull();
  });

  it('shows a company of one position as the flat list does', async () => {
    await renderSection();
    expect(screen.getByText('Analyst')).toBeInTheDocument();
    expect(screen.getByText('Globex · 2019 – Present')).toBeInTheDocument();
  });

  it('shows the flat list when the API sends no groups', async () => {
    await renderSection(jobs, null);
    expect(screen.getByText('Initech · 2015 – 2017')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /separately/ })).toBeNull();
  });

  it('heads a company in which no position has a name "No company name"', async () => {
    await renderSection([{ title: 'Lead', start_date: '2019' }, { title: 'Junior', start_date: '2015', employer_group: 'g' }], [[0, 1]]);
    expect(screen.getByText('No company name')).toBeInTheDocument();
  });

  it('offers Show separately only inside a company of several', async () => {
    await renderSection();
    expect(screen.getAllByRole('button', { name: /separately/ })).toHaveLength(3);
    expect(screen.getByRole('button', { name: 'Show Senior Engineer at Initech separately' })).toBeInTheDocument();
  });

  it('saves Show separately: the loaded list, one entry with a new group, nothing dropped or reordered', async () => {
    await renderSection();
    click('Show Senior Engineer at Initech separately');
    await settle();
    expect(fake.calls).toHaveLength(1);
    const { section, base, value } = fake.calls[0];
    expect(section).toBe('experience');
    expect(base).toEqual(jobs);
    const sent = value as Experience[];
    expect(sent.map((e) => e.title)).toEqual(jobs.map((e) => e.title));
    expect(sent[2].employer_group).toBeTruthy();
    expect(sent[2].employer_group!.length).toBeLessThanOrEqual(64);
    expect(sent[2]).toEqual({ ...jobs[2], employer_group: sent[2].employer_group });
    expect([sent[0], sent[1], sent[3]]).toEqual([jobs[0], jobs[1], jobs[3]]);
  });

  it('saves Group with: one new value on every position of both companies', async () => {
    await renderSection();
    click('Group Globex with another company');
    click('Group Globex with Initech');
    await settle();
    const sent = fake.calls[0].value as Experience[];
    const id = sent[0].employer_group;
    expect(id).toBeTruthy();
    expect(sent.map((e) => e.employer_group)).toEqual([id, id, id, id]);
    expect(sent.map((e) => e.company)).toEqual(jobs.map((e) => e.company));
  });

  it('offers no Group with when there is only one company', async () => {
    await renderSection([jobs[0], jobs[2]], [[1, 0]]);
    expect(screen.queryByRole('button', { name: /^Group/ })).toBeNull();
  });

  it('names a company by the first position shown that has a name', async () => {
    await renderSection(
      [{ company: '  ', title: 'Lead', start_date: '2019' }, { company: ' Acme ', title: 'Junior', start_date: '2015', employer_group: 'g' }],
      [[0, 1]]
    );
    expect(screen.getByText('Acme')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Show Lead at Acme separately' })).toBeInTheDocument();
  });
});

describe('Moving companies', () => {
  // Stored order: A1, B1, A2: A is one company with two positions.
  const stored: Experience[] = [
    { company: 'Acme', title: 'A1', start_date: '2010' },
    { company: 'Bolt', title: 'B1', start_date: '2012' },
    { company: 'Acme', title: 'A2', start_date: '2014' },
    { company: 'Cog', title: 'C1', start_date: '2016' },
  ];
  const acmeGroups = [[2, 0], [1], [3]];

  it('moves a whole company, its positions keeping their stored order', async () => {
    await renderSection(stored, acmeGroups);
    click('Move Acme down');
    await settle();
    expect(titles()).toEqual(['B1', 'A1', 'A2', 'C1']);
  });

  it('moves a single company up', async () => {
    await renderSection(stored, acmeGroups);
    click('Move C1 at Cog up');
    await settle();
    expect(titles()).toEqual(['A1', 'A2', 'C1', 'B1']);
  });

  it('has no Move up on the first company and no Move down on the last', async () => {
    await renderSection(stored, acmeGroups);
    expect(screen.queryByRole('button', { name: 'Move Acme up' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Move C1 at Cog down' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Move B1 at Bolt up' })).toBeInTheDocument();
  });
});

describe('Add a position', () => {
  it('fills in the company and its grouping, and puts the entry after the first stored position', async () => {
    const stored: Experience[] = [
      { company: 'Zed', title: 'Z', start_date: '2009' },
      { company: 'Acme', title: 'A1', start_date: '2010', employer_group: 'g7' },
      { company: 'Acme', title: 'A2', start_date: '2014', employer_group: 'g7' },
    ];
    await renderSection(stored, [[2, 1], [0]]);
    click('Add a position at Acme');
    const form = screen.getByRole('form', { name: 'Add position' });
    expect(within(form).getByLabelText('Company')).toHaveValue('Acme');
    fireEvent.change(within(form).getByLabelText('Title'), { target: { value: 'A0' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));
    await settle();
    expect(titles()).toEqual(['Z', 'A1', 'A0', 'A2']);
    expect(fake.data.experience![2]).toMatchObject({ company: 'Acme', title: 'A0', employer_group: 'g7' });
  });

  it('adds the company name only when its positions have no group', async () => {
    await renderSection([{ company: 'Zed', title: 'Z' }], [[0]]);
    click('Add a position at Zed');
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Z2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await settle();
    expect(fake.data.experience![1]).toEqual({ company: 'Zed', title: 'Z2' });
  });
});

describe('Failures of an action', () => {
  const failure = () => within(screen.getByRole('alert'));

  it('says the server\'s sentence on a 409 and that the profile was loaded again', async () => {
    await renderSection();
    fake.plans.push({ kind: 'status', status: 409, detail: 'This section was changed somewhere else since you opened it. Nothing was saved.' });
    click('Show Senior Engineer at Initech separately');
    await settle();
    expect(failure().getByText(/Nothing was saved\. The profile was loaded again, so what you see is what is stored\./)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Show Senior Engineer at Initech separately' })).toBeEnabled();
  });

  it('on a 409 whose reload failed, asks for a reload of the page and claims nothing', async () => {
    await renderSection();
    fake.reloadFails = true;
    fake.plans.push({ kind: 'status', status: 409, detail: 'Changed.' });
    click('Show Senior Engineer at Initech separately');
    await settle();
    expect(failure().getByText('Changed. Reload this page to see what is stored now.')).toBeInTheDocument();
  });

  it('says it was not confirmed when the server does not answer, and that trying again is safe', async () => {
    await renderSection();
    fake.plans.push({ kind: 'lost' });
    click('Show Senior Engineer at Initech separately');
    await settle();
    expect(failure().getByText(/not confirmed/)).toBeInTheDocument();
    expect(failure().getByText(/Trying again is safe\./)).toBeInTheDocument();
  });

  it('does not know whether it was saved when nothing answers and the reload fails', async () => {
    await renderSection();
    fake.reloadFails = true;
    fake.plans.push({ kind: 'lost' });
    click('Show Senior Engineer at Initech separately');
    await settle();
    expect(failure().getByText(/It is not known whether the change was saved\. Reload this page/)).toBeInTheDocument();
  });

  it('treats a proxy\'s 502 as a lost answer', async () => {
    await renderSection();
    fake.plans.push({ kind: 'status', status: 502, detail: '<html>Bad Gateway</html>' });
    click('Show Senior Engineer at Initech separately');
    await settle();
    expect(failure().getByText(/not confirmed/)).toBeInTheDocument();
  });

  it('keeps every action off while the save is on its way', async () => {
    await renderSection();
    let finish: () => void = () => {};
    fake.plans.length = 0;
    const api = await import('@/services/api');
    const real = api.saveProfileSection;
    vi.spyOn(api, 'saveProfileSection').mockImplementationOnce(
      (...a) => new Promise((r) => (finish = () => r(real(...a))))
    );
    click('Show Senior Engineer at Initech separately');
    await settle();
    for (const b of screen.getAllByRole('button', { name: /Initech|Globex|Add position/ })) expect(b).toBeDisabled();
    await act(async () => finish());
  });
});
