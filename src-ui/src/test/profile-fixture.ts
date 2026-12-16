// One invented profile in which every field of every section has a value. Invented data only:
// the repository is public.
import type { ProfileData } from '@/types/api';

// Every field of every section, none optional: a field added to ProfileData breaks the
// type-check here until it has a value, and then the test looks for it on the page.
export type DeepRequired<T> = T extends (infer U)[]
  ? DeepRequired<U>[]
  : T extends object
    ? { [K in keyof T]-?: DeepRequired<NonNullable<T[K]>> }
    : NonNullable<T>;

export const ended = {
  company: 'Northwind Traders',
  title: 'Staff Engineer',
  start_date: 'Jan 2015',
  end_date: 'Dec 2018',
  current: false,
  description: 'Ran the ordering platform.',
  highlights: ['Cut order latency by half', 'Trained eight engineers'],
  employer_group: 'group-1',
};

export const FULL: DeepRequired<ProfileData> = {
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
