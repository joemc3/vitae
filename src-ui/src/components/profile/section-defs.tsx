/* eslint-disable react-refresh/only-export-components -- descriptions of sections, not components */
// What each Profile section is: its fields, how an entry is named and shown. One form and one
// section component are driven by these.
import { Badge } from '@/components/ui/badge';
import { dateRange, joinParts } from '@/components/profile/format';
import { Details, ProfileLink } from '@/components/profile/details';
import { defineSection, type AnySection, type SectionKey } from '@/components/profile/form-model';
import type {
  Award,
  Basics,
  Certification,
  Education,
  Experience,
  LanguageSkill,
  Project,
  Publication,
  Skill,
  Volunteer,
} from '@/types/api';

const at = (what?: string | null, where?: string | null) =>
  what && where ? `${what} at ${where}` : what || where || '';

const text = (label: string, hint?: string) => ({ label, kind: 'text' as const, hint });
const multiline = (label: string, hint?: string) => ({ label, kind: 'multiline' as const, hint });
const lines = (label: string, hint?: string) => ({ label, kind: 'lines' as const, hint });
const DATE = 'Write it like 2015, March 2015 or 2015-03.';

const basics = defineSection<Basics>({
  key: 'basics',
  kind: 'object',
  title: 'Basics',
  noun: 'basics',
  empty: '',
  addAt: 'first',
  fields: {
    name: text('Name'),
    title: text('Title'),
    email: text('Email'),
    phone: text('Phone'),
    location: text('Location'),
    linkedin: text('LinkedIn', 'A web address, like https://linkedin.com/in/yourname.'),
    website: text('Website', 'A web address, like https://example.com.'),
    summary: multiline('Summary'),
  },
  label: () => 'basics',
  view: (b) => (
    <dl className="space-y-3">
      {(
        [
          ['Name', b.name],
          ['Title', b.title],
          ['Email', b.email],
          ['Phone', b.phone],
          ['Location', b.location],
          ['LinkedIn', b.linkedin],
          ['Website', b.website],
          ['Summary', b.summary],
        ] as const
      ).map(([label, value]) => (
        <div key={label}>
          <dt className="text-xs font-medium text-muted-foreground">{label}</dt>
          <dd className="whitespace-pre-line text-sm">
            {value || <span className="italic text-muted-foreground">Not set</span>}
          </dd>
        </div>
      ))}
    </dl>
  ),
});

const skills = defineSection<Skill>({
  key: 'skills',
  kind: 'list',
  title: 'Skills',
  noun: 'skill group',
  empty: 'No skills yet. Add a group of skills, like Programming or Tools.',
  addAt: 'last',
  fields: { category: text('Category'), items: lines('Skills', 'One per line.') },
  label: (s) => s.category || s.items?.[0] || 'skills',
  view: (s) => (
    <div>
      <p className="text-xs font-medium text-muted-foreground">{s.category}</p>
      <div className="mt-1 flex flex-wrap gap-1">
        {s.items?.map((item, j) => (
          <Badge key={j} variant="secondary">
            {item}
          </Badge>
        ))}
      </div>
    </div>
  ),
});

const experience = defineSection<Experience>({
  key: 'experience',
  kind: 'list',
  title: 'Experience',
  noun: 'position',
  empty: 'No work experience yet. Add a position.',
  addAt: 'first',
  formNote: 'The public page shows the highlights. The description is used for resumes, and the AI reads it when it writes for a job.',
  fields: {
    company: text('Company'),
    title: text('Title'),
    start_date: text('Start date', DATE),
    end_date: text('End date', DATE),
    current: { label: 'I work here now', kind: 'bool' },
    description: multiline('Description', 'Used for resumes, and read by the AI when it writes for a job. The public page does not show it.'),
    highlights: lines('Highlights', 'One per line. The public page shows these.'),
    // Which entries are one company is set with "Group with"; it is never shown or typed.
    employer_group: null,
  },
  label: (e) => at(e.title, e.company) || 'position',
  view: (e) => (
    <>
      <p className="font-medium">{e.title}</p>
      <p className="text-sm text-muted-foreground">
        {joinParts([e.company, dateRange(e.start_date, e.end_date, e.current)])}
      </p>
      <Details exp={e} />
    </>
  ),
});

const education = defineSection<Education>({
  key: 'education',
  kind: 'list',
  title: 'Education',
  noun: 'education entry',
  empty: 'No education yet. Add a school or a degree.',
  addAt: 'first',
  fields: {
    institution: text('Institution'),
    degree: text('Degree'),
    field: text('Field of study'),
    start_date: text('Start date', DATE),
    end_date: text('End date', DATE),
    notes: multiline('Notes'),
  },
  label: (e) => at(e.degree, e.institution) || 'education entry',
  view: (e) => (
    <>
      <p className="font-medium">
        {e.degree}
        {e.field ? ` in ${e.field}` : ''}
      </p>
      <p className="text-sm text-muted-foreground">
        {joinParts([e.institution, dateRange(e.start_date, e.end_date)])}
      </p>
      {e.notes && <p className="mt-1 text-sm">{e.notes}</p>}
    </>
  ),
});

const projects = defineSection<Project>({
  key: 'projects',
  kind: 'list',
  title: 'Projects',
  noun: 'project',
  empty: 'No projects yet. Add a project.',
  addAt: 'first',
  fields: {
    name: text('Name'),
    role: text('Role'),
    description: multiline('Description'),
    technologies: lines('Technologies', 'One per line.'),
    outcomes: lines('Outcomes', 'One per line.'),
  },
  label: (p) => p.name || 'project',
  view: (p) => (
    <>
      <p className="font-medium">{p.name}</p>
      {p.role && <p className="text-sm text-muted-foreground">{p.role}</p>}
      {p.description && <p className="mt-1 text-sm">{p.description}</p>}
      {p.technologies && p.technologies.length > 0 && (
        <div className="mt-1 flex flex-wrap gap-1">
          {p.technologies.map((t, j) => (
            <Badge key={j} variant="outline" className="text-xs">
              {t}
            </Badge>
          ))}
        </div>
      )}
      {p.outcomes && p.outcomes.length > 0 && (
        <ul className="mt-1 list-inside list-disc text-sm">
          {p.outcomes.map((o, j) => (
            <li key={j}>{o}</li>
          ))}
        </ul>
      )}
    </>
  ),
});

const certifications = defineSection<Certification>({
  key: 'certifications',
  kind: 'list',
  title: 'Certifications',
  noun: 'certification',
  empty: 'No certifications yet. Add a certification.',
  addAt: 'first',
  fields: {
    name: text('Name'),
    issuer: text('Issuer'),
    date_obtained: text('Date obtained', DATE),
    expiration: text('Expires', DATE),
    credential_id: text('Credential ID'),
  },
  label: (c) => c.name || 'certification',
  view: (c) => (
    <>
      <p className="font-medium">{c.name}</p>
      <p className="text-sm text-muted-foreground">
        {joinParts([c.issuer, c.date_obtained, c.expiration && `Expires ${c.expiration}`])}
      </p>
      {c.credential_id && (
        <p className="text-sm text-muted-foreground">Credential ID: {c.credential_id}</p>
      )}
    </>
  ),
});

const publications = defineSection<Publication>({
  key: 'publications',
  kind: 'list',
  title: 'Publications',
  noun: 'publication',
  empty: 'No publications yet. Add a publication.',
  addAt: 'first',
  fields: {
    title: text('Title'),
    venue: text('Venue'),
    date: text('Date', DATE),
    url: text('Web address', 'Like https://example.com/paper.'),
  },
  label: (p) => p.title || 'publication',
  view: (p) => (
    <>
      <p className="font-medium">{p.title}</p>
      <p className="text-sm text-muted-foreground">{joinParts([p.venue, p.date])}</p>
      {p.url && (
        <p className="break-all text-sm">
          <ProfileLink url={p.url} />
        </p>
      )}
    </>
  ),
});

const awards = defineSection<Award>({
  key: 'awards',
  kind: 'list',
  title: 'Awards',
  noun: 'award',
  empty: 'No awards yet. Add an award.',
  addAt: 'first',
  fields: {
    title: text('Title'),
    issuer: text('Issuer'),
    date: text('Date', DATE),
    description: multiline('Description'),
  },
  label: (a) => a.title || 'award',
  view: (a) => (
    <>
      <p className="font-medium">{a.title}</p>
      <p className="text-sm text-muted-foreground">{joinParts([a.issuer, a.date])}</p>
      {a.description && <p className="mt-1 text-sm">{a.description}</p>}
    </>
  ),
});

const volunteer = defineSection<Volunteer>({
  key: 'volunteer',
  kind: 'list',
  title: 'Volunteer Experience',
  noun: 'volunteer entry',
  empty: 'No volunteer experience yet. Add an entry.',
  addAt: 'first',
  fields: {
    organization: text('Organization'),
    role: text('Role'),
    start_date: text('Start date', DATE),
    end_date: text('End date', DATE),
    description: multiline('Description'),
  },
  label: (v) => at(v.role, v.organization) || 'volunteer entry',
  view: (v) => (
    <>
      <p className="font-medium">{v.role}</p>
      <p className="text-sm text-muted-foreground">
        {joinParts([v.organization, dateRange(v.start_date, v.end_date)])}
      </p>
      {v.description && <p className="mt-1 text-sm">{v.description}</p>}
    </>
  ),
});

const languages = defineSection<LanguageSkill>({
  key: 'languages',
  kind: 'list',
  title: 'Languages',
  noun: 'language',
  empty: 'No languages yet. Add a language.',
  addAt: 'last',
  fields: { language: text('Language'), proficiency: text('Proficiency') },
  label: (l) => l.language || 'language',
  view: (l) => (
    <>
      <p className="font-medium">{l.language}</p>
      {l.proficiency && <p className="text-sm text-muted-foreground">{l.proficiency}</p>}
    </>
  ),
});

// In the order of the page.
export const SECTIONS: AnySection[] = [
  basics,
  skills,
  experience,
  education,
  projects,
  certifications,
  publications,
  awards,
  volunteer,
  languages,
];

export const SECTION: Record<SectionKey, AnySection> = Object.fromEntries(
  SECTIONS.map((s) => [s.key, s])
) as Record<SectionKey, AnySection>;
