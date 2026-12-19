import type { Shape } from './draft';
import { addCompanyBelow, addPositionAt, companyPaths, hasPlace, headingOf, moveCompany, settledExperience, withoutBare } from './experience-rules';

const text = (label: string) => ({ kind: 'text' as const, label });
const lines = (label: string, item: string) => ({ kind: 'lines' as const, label, item });

// The sections and fields of a resume, as `RESUME` in src-api/app/services/content_rules.py has them.
export const RESUME_SHAPE: Shape = {
  sections: {
    basics: {
      kind: 'entry',
      label: 'Basics',
      fields: {
        name: text('name'), title: text('title'), email: text('email'), phone: text('phone'),
        location: text('location'), linkedin: text('LinkedIn'), website: text('website'),
      },
    },
    summary: { kind: 'text', label: 'Summary' },
    experience: {
      kind: 'entries',
      label: 'Experience',
      item: 'Position',
      first: 'title',
      tidy: withoutBare,
      hasPlace,
      headingOf,
      grouping: {
        attribute: 'data-company',
        word: 'Company',
        insideNote: 'Positions at one company stand by date. Change a date to change the order.',
        move: moveCompany,
        addGroup: addCompanyBelow,
        addToGroup: addPositionAt,
      },
      fields: {
        company: text('company'), title: text('title'), start_date: text('start date'), end_date: text('end date'),
        bullets: lines('bullets', 'bullet'), employer_group: { kind: 'group', label: 'group' },
      },
    },
    skills: { kind: 'entries', label: 'Skills', item: 'Skill group', fields: { category: text('category'), items: lines('items', 'skill') } },
    education: {
      kind: 'entries', label: 'Education', item: 'Degree', first: 'degree',
      fields: { institution: text('institution'), degree: text('degree'), end_date: text('end date') },
    },
    certifications: {
      kind: 'entries', label: 'Certifications', item: 'Certification',
      fields: { name: text('name'), issuer: text('issuer'), date: text('date') },
    },
    projects: {
      kind: 'entries', label: 'Projects', item: 'Project',
      fields: { name: text('name'), description: text('description'), technologies: lines('technologies', 'technology') },
    },
    publications: {
      kind: 'entries', label: 'Publications', item: 'Publication',
      fields: { title: text('title'), venue: text('venue'), date: text('date') },
    },
    awards: { kind: 'entries', label: 'Awards', item: 'Award', fields: { title: text('title'), issuer: text('issuer'), date: text('date') } },
    languages: { kind: 'entries', label: 'Languages', item: 'Language', fields: { language: text('language'), proficiency: text('proficiency') } },
  },
  // Grouping, order and "Present" depend on a position's company and dates.
  settled: settledExperience,
  sharedPaths: companyPaths,
  redraw: (path) => path[0] === 'experience' && ['company', 'start_date', 'end_date'].includes(path[2]),
};
