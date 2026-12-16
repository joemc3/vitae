import type { PortfolioData } from '@/types/portfolio';

// Invented person. Every section is filled; each company has one position.
export const THEMES = ['coral', 'jade', 'onyx', 'quartz', 'serene'] as const;

export function makeData(theme: string, siteType: 'portfolio' | 'targeted'): PortfolioData {
  return {
    profile: {
      fullName: 'Jordan Example',
      title: 'Platform Engineer',
      summary: 'Builds dependable internal platforms for small teams.',
      location: 'Springfield',
    },
    contact: {
      email: 'jordan@example.com',
      phone: '+1 555 0100',
      website: 'https://jordan.example.com',
      socialLinks: [{ platform: 'LinkedIn', url: 'https://linkedin.example.com/in/jordan' }],
    },
    workExperience: [
      {
        company: 'Northwind Works',
        location: 'Springfield',
        title: 'Lead Engineer',
        startDate: '2021-03',
        endDate: 'Present',
        responsibilities: ['Led the move to a shared build system.', 'Cut deploy time from 40 to 9 minutes.'],
      },
      {
        company: 'Harbor Light Labs',
        title: 'Software Engineer',
        startDate: '2017-06',
        endDate: '2021-02',
        responsibilities: ['Built the billing service.'],
      },
      {
        company: 'Fernhill Studio',
        title: 'Junior Developer',
        startDate: '2015',
        endDate: '2017-05',
        responsibilities: ['Maintained client sites.'],
      },
    ],
    projects: [
      {
        name: 'Tidepool',
        description: 'A small queue for batch jobs.',
        role: 'Author',
        technologies: ['Go', 'PostgreSQL'],
        outcomes: ['Used by three teams.'],
        url: 'https://example.com/tidepool',
      },
    ],
    education: [
      {
        institution: 'Lakeside University',
        degree: 'BSc',
        fieldOfStudy: 'Computer Science',
        startDate: '2011',
        endDate: '2015',
        notes: 'Graduated with honours.',
      },
    ],
    skills: [
      { category: 'Languages', items: ['Python', 'Go', 'TypeScript'] },
      { category: 'Tools', items: ['Docker', 'PostgreSQL'] },
    ],
    certifications: [
      { name: 'Cloud Practitioner', issuer: 'Example Cloud', dateObtained: '2020-05', credentialId: 'EX-1234' },
    ],
    publications: [
      { title: 'Small queues for small teams', venue: 'Example Journal', date: '2019', url: 'https://example.com/paper' },
    ],
    awards: [{ title: 'Engineering Award', issuer: 'Northwind Works', date: '2022', description: 'For the build system.' }],
    volunteer: [
      {
        organization: 'Springfield Code Club',
        role: 'Mentor',
        startDate: '2019',
        endDate: '2023',
        description: 'Weekly sessions for teenagers.',
      },
    ],
    languages: [{ language: 'English', proficiency: 'Native' }],
    theme: { name: theme },
    siteType,
    jobPosting:
      siteType === 'targeted'
        ? { company: 'Contoso Example', title: 'Senior Platform Engineer', description: 'Run the platform.' }
        : undefined,
    hasResume: true,
  };
}
