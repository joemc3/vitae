import type { FieldShape, SectionShape, Shape } from './draft';
import { addCompanyBelow, addPositionAt, companyPaths, hasPlace, headingOf, moveCompany, settledExperience, withoutBare } from './experience-rules';

const text = (label: string): FieldShape => ({ kind: 'text', label });
const lines = (label: string, item: string): FieldShape => ({ kind: 'lines', label, item });

/** What a page prints, section by section: the content's own names (`printed` of a site's content). */
export type Printed = Record<string, string[]>;

// The sections and fields of a site's content, as `SITE` in src-api/app/services/content_rules.py has
// them. `location` and `url` are printed by the page without a place to edit them, and unknown to the
// server's section rules: they are here so that they are kept.
const SECTIONS: Record<string, { label: string; item?: string; kind: SectionShape['kind']; fields?: Record<string, FieldShape> }> = {
  basics: {
    kind: 'entry',
    label: 'Basics',
    fields: {
      name: text('name'), title: text('title'), email: text('email'), phone: text('phone'),
      location: text('location'), linkedin: text('LinkedIn'), website: text('website'), summary: text('summary'),
    },
  },
  skills: { kind: 'entries', label: 'Skills', item: 'Skill group', fields: { category: text('category'), items: lines('items', 'skill') } },
  experience: {
    kind: 'entries',
    label: 'Experience',
    item: 'Position',
    fields: {
      company: text('company'), title: text('title'), start_date: text('start date'), end_date: text('end date'),
      current: { kind: 'flag', label: 'current' }, description: text('description'), highlights: lines('highlights', 'highlight'),
      employer_group: { kind: 'group', label: 'group' }, location: text('location'),
    },
  },
  education: {
    kind: 'entries', label: 'Education', item: 'Degree',
    fields: {
      institution: text('institution'), degree: text('degree'), field: text('field of study'),
      start_date: text('start date'), end_date: text('end date'), notes: text('notes'),
    },
  },
  certifications: {
    kind: 'entries', label: 'Certifications', item: 'Certification',
    fields: {
      name: text('name'), issuer: text('issuer'), date_obtained: text('date obtained'), expiration: text('expiration'),
      credential_id: text('credential ID'),
    },
  },
  projects: {
    kind: 'entries', label: 'Projects', item: 'Project',
    fields: {
      name: text('name'), description: text('description'), role: text('role'), technologies: lines('technologies', 'technology'),
      outcomes: lines('outcomes', 'outcome'), url: text('address'),
    },
  },
  publications: {
    kind: 'entries', label: 'Publications', item: 'Publication',
    fields: { title: text('title'), venue: text('venue'), date: text('date'), url: text('address') },
  },
  awards: {
    kind: 'entries', label: 'Awards', item: 'Award',
    fields: { title: text('title'), issuer: text('issuer'), date: text('date'), description: text('description') },
  },
  volunteer: {
    kind: 'entries', label: 'Volunteer work', item: 'Volunteer role',
    fields: { organization: text('organization'), role: text('role'), start_date: text('start date'), end_date: text('end date'), description: text('description') },
  },
  languages: { kind: 'entries', label: 'Languages', item: 'Language', fields: { language: text('language'), proficiency: text('proficiency') } },
};

// The fields the server completes to an address (`URL_FIELDS` in section_rules.py), and how
// (`complete_url`): the same address typed with and without its scheme is one value.
const ADDRESSES: Record<string, string[]> = { basics: ['linkedin', 'website'], publications: ['url'] };
const SCHEME = /^[a-z][a-z0-9+.-]*:(?!\d+(?:[/?#]|$))/i;
export function completeUrl(t: string): string {
  return !t || /\s/.test(t) || SCHEME.test(t) ? t : `https://${t}`;
}

// What the page prints in another form than it is stored, or what moves others (a company's name
// groups positions; a date is written as "Mar 2015", "Present"; a degree and its field are one line).
const REDRAW: Record<string, string[]> = {
  experience: ['company', 'start_date', 'end_date'],
  education: ['degree', 'field', 'start_date', 'end_date'],
  volunteer: ['start_date', 'end_date'],
  certifications: ['date_obtained', 'expiration'],
  publications: ['date'],
  awards: ['date'],
};

const cache = new Map<string, Shape>();

/**
 * The shape of a site's content for one page. `printed` says which sections and fields the page shows
 * with a place to edit them (`printed` of the content answer); the rest is kept but hidden: never
 * offered under Add, never gone to. Without it (a draft read from the tab's storage) every field is
 * a place. The order of fields inside an entry is the page's order, the hidden ones last.
 */
export function siteShape(printed?: Printed | null): Shape {
  const key = printed ? JSON.stringify(Object.entries(printed).sort(([a], [b]) => (a < b ? -1 : 1))) : '';
  const known = cache.get(key);
  if (known) return known;
  const sections: Record<string, SectionShape> = {};
  for (const [name, def] of Object.entries(SECTIONS)) {
    const shown = printed ? printed[name] : undefined;
    const sectionHidden = !!printed && !shown;
    const all = def.fields ?? {};
    const order = shown ? [...shown.filter((f) => f in all), ...Object.keys(all).filter((f) => !shown.includes(f))] : Object.keys(all);
    const fields: Record<string, FieldShape> = {};
    for (const f of order) {
      const field: FieldShape = { ...all[f] };
      if (printed && (sectionHidden || !shown!.includes(f)) && field.kind !== 'group' && field.kind !== 'flag') field.hidden = true;
      if (ADDRESSES[name]?.includes(f)) field.normalise = completeUrl;
      fields[f] = field;
    }
    const section: SectionShape = { kind: def.kind, label: def.label, item: def.item };
    if (def.kind !== 'text') section.fields = fields;
    if (sectionHidden) section.hidden = true;
    if (name === 'experience') {
      section.first = 'title';
      section.tidy = withoutBare;
      section.hasPlace = hasPlace;
      section.headingOf = headingOf;
      section.grouping = {
        attribute: 'data-company',
        word: 'Company',
        insideNote: 'Positions at one company stand by date. Change a date to change the order.',
        move: moveCompany,
        addGroup: addCompanyBelow,
        addToGroup: addPositionAt,
      };
    }
    sections[name] = section;
  }
  const shape: Shape = {
    sections,
    settled: settledExperience,
    sharedPaths: companyPaths,
    redraw: (path) => !!REDRAW[path[0]]?.includes(path[2]),
  };
  cache.set(key, shape);
  return shape;
}

/** Every field a place: for a draft that is read from storage before its page is known. */
export const SITE_SHAPE_ALL: Shape = siteShape(null);
