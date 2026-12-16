import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SynthesisProvider } from '@/contexts/synthesis-context';
import ProfilePage from '@/pages/profile';
import type { ProfileData } from '@/types/api';

// Every field of every section, none optional: a field added to ProfileData breaks the
// type-check here until it has a value, and then the test looks for it on the page.
type DeepRequired<T> = T extends (infer U)[]
  ? DeepRequired<U>[]
  : T extends object
    ? { [K in keyof T]-?: DeepRequired<NonNullable<T[K]>> }
    : NonNullable<T>;

const ended = {
  company: 'Northwind Traders',
  title: 'Staff Engineer',
  start_date: 'Jan 2015',
  end_date: 'Dec 2018',
  current: false,
  description: 'Ran the ordering platform.',
  highlights: ['Cut order latency by half', 'Trained eight engineers'],
  employer_group: 'group-1',
};

const FULL: DeepRequired<ProfileData> = {
  basics: {
    name: 'Jane Q. Example',
    title: 'Principal Engineer',
    email: 'jane@example.test',
    phone: '+1 555 0100',
    location: 'Springfield',
    linkedin: 'https://linkedin.example/in/jane',
    website: 'https://jane.example',
    summary: 'Builds dependable systems.',
  },
  skills: [{ category: 'Programming', items: ['Haskell', 'Prolog'] }],
  experience: [
    ended,
    {
      company: 'Contoso Ltd',
      title: 'Director of Platforms',
      start_date: 'Feb 2019',
      end_date: 'Nov 2024',
      current: true,
      description: 'Leads the platform group.',
      highlights: ['Moved everything to one region'],
      employer_group: 'group-2',
    },
  ],
  education: [
    {
      institution: 'Fabrikam University',
      degree: 'BSc',
      field: 'Mathematics',
      start_date: 'Sep 2005',
      end_date: 'Jun 2009',
      notes: 'Graduated with honours.',
    },
  ],
  certifications: [
    {
      name: 'Certified Cheese Grader',
      issuer: 'Dairy Board',
      date_obtained: 'Mar 2020',
      expiration: 'Mar 2026',
      credential_id: 'CCG-7731',
    },
  ],
  projects: [
    {
      name: 'Lighthouse',
      description: 'A tool that watches tides.',
      role: 'Lead author',
      technologies: ['Zig', 'SQLite'],
      outcomes: ['Adopted by three harbours', 'Won a local prize'],
    },
  ],
  publications: [
    {
      title: 'On Tidal Queues',
      venue: 'Journal of Harbour Studies',
      date: 'Oct 2021',
      url: 'https://journal.example/tidal-queues',
    },
  ],
  awards: [
    {
      title: 'Golden Anchor',
      issuer: 'Harbour Guild',
      date: 'May 2022',
      description: 'For work on the tide tables.',
    },
  ],
  volunteer: [
    {
      organization: 'Riverbank Cleanup',
      role: 'Crew Lead',
      start_date: 'Apr 2016',
      end_date: 'Sep 2017',
      description: 'Organised weekend crews.',
    },
  ],
  languages: [{ language: 'Esperanto', proficiency: 'Conversational' }],
};

let profile: { data: ProfileData; photo_path: string | null } = { data: FULL, photo_path: null };

vi.mock('@/services/api', () => ({ synthesizeProfile: vi.fn() }));
vi.mock('@/components/PhotoUpload', () => ({ PhotoUpload: () => null }));
vi.mock('@/hooks/use-profile', () => ({
  useProfile: () => ({ data: profile, isLoading: false, error: null }),
  usePatchProfile: () => ({ mutate: vi.fn() }),
}));
vi.mock('@/hooks/use-settings', () => ({ useApiKeyStatuses: () => ({ data: [] }) }));

function renderPage(data: ProfileData) {
  profile = { data, photo_path: null };
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SynthesisProvider>
        <ProfilePage />
      </SynthesisProvider>
    </QueryClientProvider>
  );
}

// The textual leaves of a value.
function leaves(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) value.forEach((v) => leaves(v, out));
  else if (value && typeof value === 'object') Object.values(value).forEach((v) => leaves(v, out));
  return out;
}

describe('Profile page shows what goes public', () => {
  it('shows every value of every section', () => {
    renderPage(FULL);
    const text = document.body.textContent ?? '';
    // The basics sit in fields, not in text nodes of their own: look for the values in the text.
    // employer_group is the one field the page does not show: it is only a label that ties
    // entries to one company, and printing it would show a person an internal value.
    const hidden = new Set(FULL.experience.map((e) => e.employer_group));
    const missing = leaves(FULL)
      .filter((v) => !hidden.has(v))
      .filter((v) => !text.includes(v));
    expect(missing).toEqual([]);
  });

  // profile_transform.py: the end date if there is one, else Present for a current job.
  it('ends a job as the public page does', () => {
    renderPage({
      experience: [
        { company: 'Contoso Ltd', start_date: 'Feb 2019', current: true },
        { company: 'Fabrikam', start_date: 'Feb 2019', end_date: 'Nov 2024', current: true },
        ended,
      ],
    });
    expect(screen.getByText('Contoso Ltd · Feb 2019 – Present')).toBeInTheDocument();
    expect(screen.getByText('Fabrikam · Feb 2019 – Nov 2024')).toBeInTheDocument();
    expect(screen.getByText('Northwind Traders · Jan 2015 – Dec 2018')).toBeInTheDocument();
  });

  it('names the new sections as the public page does', () => {
    renderPage(FULL);
    for (const name of ['Publications', 'Awards', 'Volunteer Experience', 'Languages']) {
      expect(screen.getByText(name)).toBeInTheDocument();
    }
  });

  it('makes a link only of an http or https address', () => {
    renderPage({
      publications: [
        { title: 'Safe', url: 'https://journal.example/a' },
        { title: 'Unsafe', url: 'javascript:alert(1)' },
        { title: 'Odd', url: 'ftp://files.example/b' },
      ],
    });
    expect(screen.getByRole('link', { name: 'https://journal.example/a' })).toHaveAttribute(
      'href',
      'https://journal.example/a'
    );
    expect(screen.getByText('javascript:alert(1)')).toBeInTheDocument();
    expect(screen.getByText('ftp://files.example/b')).toBeInTheDocument();
    expect(screen.getAllByRole('link')).toHaveLength(1);
  });

  it('leaves no stray separators where values are missing', () => {
    renderPage({
      experience: [{ title: 'Engineer', company: 'Acme', start_date: 'Jan 2020', current: true }],
      education: [{ degree: 'BA', institution: 'Hooli College' }],
      certifications: [{ name: 'Cert', expiration: 'Jan 2030' }],
      publications: [{ title: 'Paper', venue: 'Venue' }],
      awards: [{ title: 'Prize', date: '2020' }],
      volunteer: [{ role: 'Helper', organization: 'Org' }],
    });
    const lines = ['Acme · Jan 2020 – Present', 'Hooli College', 'Expires Jan 2030', 'Venue', '2020', 'Org'];
    for (const line of lines) expect(screen.getByText(line)).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/·\s*(–|·|$)|–\s*$|^\s*[·–]/m);
  });
});
