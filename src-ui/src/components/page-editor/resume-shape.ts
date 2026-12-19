import type { Shape } from './draft';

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
      fields: {
        company: text('company'), title: text('title'), start_date: text('start date'), end_date: text('end date'),
        bullets: lines('bullets', 'bullet'), employer_group: { kind: 'group', label: 'group' },
      },
    },
    skills: { kind: 'entries', label: 'Skills', fields: { category: text('category'), items: lines('items', 'skill') } },
    education: {
      kind: 'entries', label: 'Education',
      fields: { institution: text('institution'), degree: text('degree'), end_date: text('end date') },
    },
    certifications: {
      kind: 'entries', label: 'Certifications',
      fields: { name: text('name'), issuer: text('issuer'), date: text('date') },
    },
    projects: {
      kind: 'entries', label: 'Projects',
      fields: { name: text('name'), description: text('description'), technologies: lines('technologies', 'technology') },
    },
    publications: {
      kind: 'entries', label: 'Publications',
      fields: { title: text('title'), venue: text('venue'), date: text('date') },
    },
    awards: { kind: 'entries', label: 'Awards', fields: { title: text('title'), issuer: text('issuer'), date: text('date') } },
    languages: { kind: 'entries', label: 'Languages', fields: { language: text('language'), proficiency: text('proficiency') } },
  },
  // Grouping, order and "Present" depend on a position's company and dates.
  redraw: (path) => path[0] === 'experience' && ['company', 'start_date', 'end_date'].includes(path[2]),
};
