import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { onlineManager, QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { ExperienceSection } from '@/components/profile/experience-section';
import * as api from '@/services/api';
import type { Experience } from '@/types/api';

vi.mock('@/services/api', () => ({ saveProfileSection: vi.fn() }));
const save = vi.mocked(api.saveProfileSection);
const settle = () => act(() => new Promise((r) => setTimeout(r, 10)));

const jobs: Experience[] = [
  { company: 'Initech', title: 'Engineer', start_date: '2015', end_date: '2017', description: 'Built TPS reports.', highlights: ['Cut paper use'] },
  { company: 'Globex', title: 'Analyst', start_date: '2019', current: true },
  { company: 'initech ', title: 'Senior Engineer', start_date: '2017', end_date: '2018' },
  { company: 'Initech Labs', title: 'Researcher', start_date: '2018', end_date: '2019', employer_group: 'x1' },
];
// Initech's two positions (as the server ordered them), then Globex, then a position by hand under Initech.
const groups = [[0, 2, 3], [1]];

// The profile page's own query: what the section reloads after a failed save.
const load = vi.fn();
function Page({ experience, g }: { experience: Experience[]; g: number[][] | null }) {
  useQuery({ queryKey: ['profile'], queryFn: load, retry: false, initialData: 'loaded', staleTime: Infinity });
  return <ExperienceSection experience={experience} groups={g ?? undefined} />;
}

function renderSection(experience = jobs, g: number[][] | null = groups) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Page experience={experience} g={g} />
    </QueryClientProvider>
  );
}

beforeEach(() => {
  save.mockClear();
  load.mockReset();
  load.mockResolvedValue('loaded again');
});
afterEach(() => onlineManager.setOnline(true));

describe('Experience grouped by company', () => {
  it('shows a company of several positions under one heading, each with its own dates', () => {
    renderSection();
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

  it('does not repeat the name in another spelling: the server judged it one company', () => {
    renderSection([{ company: 'Initech, Inc.', title: 'Lead', start_date: '2019' }, { company: 'Initech', title: 'Junior', start_date: '2015' }], [[0, 1]]);
    expect(screen.getByText('Initech, Inc.')).toBeInTheDocument();
    expect(screen.queryByText(/Initech · /)).toBeNull();
  });

  it('shows a company of one position as the flat list does', () => {
    renderSection();
    expect(screen.getByText('Analyst')).toBeInTheDocument();
    expect(screen.getByText('Globex · 2019 – Present')).toBeInTheDocument();
  });

  it('shows the flat list when the API sends no groups', () => {
    renderSection(jobs, null);
    expect(screen.getByText('Initech · 2015 – 2017')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /separately/ })).toBeNull();
  });

  it('offers Show separately only inside a company of several', () => {
    renderSection();
    expect(screen.getAllByRole('button', { name: /separately/ })).toHaveLength(3);
    expect(screen.getByRole('button', { name: 'Show Senior Engineer at Initech separately' })).toBeInTheDocument();
  });

  it('saves Show separately: the loaded list, one entry with a new group, nothing dropped or reordered', async () => {
    save.mockResolvedValue({} as never);
    renderSection();
    fireEvent.click(screen.getByRole('button', { name: 'Show Senior Engineer at Initech separately' }));
    await settle();
    expect(save).toHaveBeenCalledTimes(1);
    const [section, base, value] = save.mock.calls[0];
    expect(section).toBe('experience');
    expect(base).toBe(jobs);
    const sent = value as Experience[];
    expect(sent).toHaveLength(4);
    expect(sent.map((e) => e.title)).toEqual(jobs.map((e) => e.title));
    expect(sent[2].employer_group).toBeTruthy();
    expect(sent[2].employer_group!.length).toBeLessThanOrEqual(64);
    expect(sent[2]).toEqual({ ...jobs[2], employer_group: sent[2].employer_group });
    expect([sent[0], sent[1], sent[3]]).toEqual([jobs[0], jobs[1], jobs[3]]);
  });

  it('saves Group with: one new value on every position of both companies', async () => {
    save.mockResolvedValue({} as never);
    renderSection();
    fireEvent.click(screen.getByRole('button', { name: 'Group Globex with another company' }));
    fireEvent.click(screen.getByRole('button', { name: 'Group Globex with Initech' }));
    await settle();
    const sent = save.mock.calls[0][2] as Experience[];
    const id = sent[0].employer_group;
    expect(id).toBeTruthy();
    expect(sent.map((e) => e.employer_group)).toEqual([id, id, id, id]);
    expect(sent.map((e) => e.company)).toEqual(jobs.map((e) => e.company));
  });

  it('offers no Group with when there is only one company', () => {
    renderSection([jobs[0], jobs[2]], [[1, 0]]);
    expect(screen.queryByRole('button', { name: /Group/ })).toBeNull();
  });

  it('disables the actions while saving', async () => {
    let finish: (v: never) => void = () => {};
    save.mockReturnValue(new Promise((r) => (finish = r)));
    renderSection();
    fireEvent.click(screen.getByRole('button', { name: 'Show Senior Engineer at Initech separately' }));
    await settle();
    for (const b of screen.getAllByRole('button')) expect(b).toBeDisabled();
    await act(async () => finish({} as never));
  });

  const separately = () => fireEvent.click(screen.getByRole('button', { name: 'Show Senior Engineer at Initech separately' }));
  const conflict = async () => {
    throw { response: { status: 409, data: { detail: 'This section was changed somewhere else since you opened it. Nothing was saved.' } } };
  };
  const RELOADED = /The profile was loaded again, so what you see is what is stored\./;

  it('says the server\'s sentence on a 409 and, once the profile is loaded again, that it is', async () => {
    save.mockImplementation(conflict);
    renderSection();
    separately();
    await settle();
    expect(screen.getByText(/This section was changed somewhere else since you opened it\. Nothing was saved\./)).toBeInTheDocument();
    expect(screen.getByText(RELOADED)).toBeInTheDocument();
    expect(load).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Show Senior Engineer at Initech separately' })).toBeEnabled();
  });

  it('on a 409 whose reload failed, asks for a reload of the page and claims nothing', async () => {
    save.mockImplementation(conflict);
    load.mockRejectedValue(new Error('Network Error'));
    renderSection();
    separately();
    await settle();
    const alert = screen.getByRole('alert');
    expect(within(alert).getByText(/Nothing was saved\. Reload this page to see what is stored now\./)).toBeInTheDocument();
    expect(within(alert).queryByText(RELOADED)).toBeNull();
  });

  it('says it was not confirmed when the server does not answer and the profile is loaded again', async () => {
    save.mockRejectedValue(new Error('Network Error'));
    renderSection();
    separately();
    await settle();
    const alert = screen.getByRole('alert');
    expect(within(alert).getByText(/not confirmed/)).toBeInTheDocument();
    expect(within(alert).getByText(RELOADED)).toBeInTheDocument();
  });

  it('does not know whether it was saved when nothing answers and the reload fails', async () => {
    save.mockRejectedValue(new Error('Network Error'));
    load.mockRejectedValue(new Error('Network Error'));
    renderSection();
    separately();
    await settle();
    const alert = screen.getByRole('alert');
    expect(within(alert).getByText('It is not known whether the change was saved. Reload this page when the server answers.')).toBeInTheDocument();
    expect(within(alert).queryByText(RELOADED)).toBeNull();
  });

  it('does not say the profile was loaded again when the browser went offline during the save', async () => {
    save.mockImplementation(async () => {
      onlineManager.setOnline(false);
      throw new Error('Network Error');
    });
    renderSection();
    separately();
    await settle();
    expect(load).not.toHaveBeenCalled();
    expect(screen.getByText(/It is not known whether the change was saved\./)).toBeInTheDocument();
    expect(screen.queryByText(RELOADED)).toBeNull();
  });

  it('shows nothing and keeps the actions off while the reload runs', async () => {
    save.mockRejectedValue(new Error('Network Error'));
    let done: (v: string) => void = () => {};
    load.mockReturnValue(new Promise<string>((r) => (done = r)));
    renderSection();
    separately();
    await settle();
    expect(screen.queryByRole('alert')).toBeNull();
    for (const b of screen.getAllByRole('button')) expect(b).toBeDisabled();
    await act(async () => done('loaded again'));
    await settle();
    expect(within(screen.getByRole('alert')).getByText(RELOADED)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Show Senior Engineer at Initech separately' })).toBeEnabled();
  });

  it('names a company by the first position shown that has a name', () => {
    renderSection(
      [{ company: '  ', title: 'Lead', start_date: '2019' }, { company: ' Acme ', title: 'Junior', start_date: '2015', employer_group: 'g' }],
      [[0, 1]]
    );
    expect(screen.getByText('Acme')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Show Lead at Acme separately' })).toBeInTheDocument();
  });
});
