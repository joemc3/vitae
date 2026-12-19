import { describe, expect, it } from 'vitest';
import { addEntry, addField, cleaned, emptyEntry, fits, firstTextOf, missingFields, sameContent, setText, startDraft } from './draft';
import { completeUrl, siteShape, SITE_SHAPE_ALL, type Printed } from './site-shape';

// What a targeted page of the Onyx theme prints (src-api/app/services/site_printed.py): no awards,
// no volunteer work, no start date for an education entry.
const TARGETED: Printed = {
  basics: ['name', 'title', 'summary', 'email', 'phone', 'website'],
  skills: ['category', 'items'],
  experience: ['title', 'company', 'start_date', 'end_date', 'highlights'],
  projects: ['name', 'description', 'role', 'technologies', 'outcomes'],
  education: ['institution', 'degree', 'field', 'end_date'],
  certifications: ['name', 'issuer', 'date_obtained', 'expiration', 'credential_id'],
  languages: ['language', 'proficiency'],
};

describe('siteShape', () => {
  const shape = siteShape(TARGETED);

  it('knows the ten sections with the content\'s own names, hidden ones included', () => {
    expect(Object.keys(shape.sections)).toEqual([
      'basics', 'skills', 'experience', 'education', 'certifications', 'projects', 'publications', 'awards', 'volunteer', 'languages',
    ]);
    expect(shape.sections.basics.fields?.summary.kind).toBe('text');
    expect(shape.sections.experience.fields?.current.kind).toBe('flag');
    expect(shape.sections.experience.fields?.highlights.kind).toBe('lines');
    expect(shape.sections.projects.fields?.url).toBeDefined();
    expect(shape.sections.experience.fields?.location).toBeDefined();
  });

  it('hides what the page does not print, and nothing else', () => {
    expect(shape.sections.awards.hidden).toBe(true);
    expect(shape.sections.volunteer.hidden).toBe(true);
    expect(shape.sections.publications.hidden).toBe(true);
    expect(shape.sections.experience.hidden).toBeUndefined();
    expect(shape.sections.education.fields?.start_date.hidden).toBe(true);
    expect(shape.sections.education.fields?.end_date.hidden).toBeUndefined();
    expect(shape.sections.experience.fields?.location.hidden).toBe(true);
    expect(shape.sections.experience.fields?.description.hidden).toBe(true);
    expect(shape.sections.basics.fields?.linkedin.hidden).toBe(true);
    expect(shape.sections.projects.fields?.url.hidden).toBe(true);
    expect(shape.sections.projects.fields?.role.hidden).toBeUndefined();
  });

  it('puts the fields in the page\'s order, the hidden ones last', () => {
    expect(Object.keys(shape.sections.experience.fields ?? {}).slice(0, 5)).toEqual(['title', 'company', 'start_date', 'end_date', 'highlights']);
    expect(Object.keys(shape.sections.experience.fields ?? {}).slice(5).sort()).toEqual(['current', 'description', 'employer_group', 'location']);
  });

  it('without a page every field is a place', () => {
    expect(SITE_SHAPE_ALL.sections.awards.hidden).toBeUndefined();
    expect(SITE_SHAPE_ALL.sections.experience.fields?.location.hidden).toBeUndefined();
  });

  it('is the same object for the same page', () => {
    expect(siteShape({ ...TARGETED })).toBe(shape);
  });

  it('asks for a new view when a date, a company or a half of a degree line is left', () => {
    for (const path of [
      ['experience', '0', 'company'], ['experience', '0', 'start_date'], ['experience', '1', 'end_date'],
      ['education', '0', 'degree'], ['education', '0', 'field'], ['education', '0', 'end_date'],
      ['volunteer', '0', 'start_date'], ['certifications', '0', 'date_obtained'], ['certifications', '0', 'expiration'],
      ['publications', '0', 'date'], ['awards', '0', 'date'],
    ]) expect(shape.redraw(path), path.join('.')).toBe(true);
    for (const path of [['experience', '0', 'title'], ['basics', 'name'], ['skills', '0', 'category'], ['projects', '0', 'name']]) {
      expect(shape.redraw(path), path.join('.')).toBe(false);
    }
  });
});

describe('what is kept and what is compared', () => {
  const shape = siteShape(TARGETED);
  const content = {
    basics: { name: 'Perrin Larkhollow', website: 'https://perrin.example.com', linkedin: 'https://linkedin.example.com/perrin' },
    experience: [{ company: 'Fenwick Works', title: 'Engineer', location: 'Leeds', current: true, description: 'Built things.' }],
    projects: [{ name: 'Lantern', url: 'https://lantern.example.com' }],
    awards: [{ title: 'Golden Spanner' }],
  };

  it('keeps a hidden field and a hidden section in what is saved', () => {
    const out = cleaned(shape, content);
    expect(out.experience).toEqual([{ title: 'Engineer', company: 'Fenwick Works', description: 'Built things.', location: 'Leeds', current: true }]);
    expect(out.projects).toEqual([{ name: 'Lantern', url: 'https://lantern.example.com' }]);
    expect(out.awards).toEqual([{ title: 'Golden Spanner' }]);
    expect((out.basics as Record<string, string>).linkedin).toBe('https://linkedin.example.com/perrin');
  });

  it('fits stored content with fields the page does not print', () => {
    expect(fits(shape, content)).toBe(true);
  });

  it('sees an address typed without its scheme and the completed one as one value', () => {
    const typed = { basics: { name: 'Perrin Larkhollow', website: 'perrin.example.com' } };
    const stored = { basics: { name: 'Perrin Larkhollow', website: 'https://perrin.example.com' } };
    expect(sameContent(shape, typed, stored)).toBe(true);
    expect(sameContent(shape, typed, { basics: { name: 'Perrin Larkhollow', website: 'https://other.example.com' } })).toBe(false);
  });

  it('completes an address as the server does', () => {
    expect(completeUrl('example.com')).toBe('https://example.com');
    expect(completeUrl('http://example.com')).toBe('http://example.com');
    expect(completeUrl('mailto:me@example.com')).toBe('mailto:me@example.com');
    expect(completeUrl('localhost:8080')).toBe('https://localhost:8080');
    expect(completeUrl('two words')).toBe('two words');
    expect(completeUrl('')).toBe('');
  });

  it('a change of a hidden field is a change', () => {
    const changed = { ...content, experience: [{ ...content.experience[0], location: 'York' }] };
    expect(sameContent(shape, content, changed)).toBe(false);
  });
});

describe('what is offered', () => {
  const shape = siteShape(TARGETED);
  const now = {
    experience: [{ company: 'Fenwick Works', title: 'Engineer', location: 'Leeds' }],
    projects: [{ name: 'Lantern', url: 'https://lantern.example.com' }],
  };

  it('lists no field the page leaves out under Add', () => {
    expect(missingFields(shape, now, 'experience.0')).toEqual(['start_date', 'end_date', 'highlights']);
    expect(missingFields(shape, now, 'projects.0')).toEqual(['description', 'role', 'technologies', 'outcomes']);
    expect(missingFields(shape, { education: [{ degree: 'BSc' }] }, 'education.0')).toEqual(['institution', 'field', 'end_date']);
  });

  it('adds no hidden field, and nothing to a hidden section', () => {
    const state = startDraft(shape, { content: now, revision: 1 });
    expect(addField(state, 'experience.0', 'location').state).toBe(state);
    expect(addField(state, 'experience.0', 'highlights').state).not.toBe(state);
    expect(addEntry(state, 'awards').state).toBe(state);
  });

  it('makes a new entry with no hidden field, and puts the cursor on a text the page has', () => {
    expect(emptyEntry(shape, 'education')).toEqual({ institution: '', degree: '', field: '', end_date: '' });
    expect(emptyEntry(shape, 'projects')).not.toHaveProperty('url');
    const state = startDraft(shape, { content: now, revision: 1 });
    const added = addEntry(state, 'projects.0');
    expect(added.focus?.path).toBe('projects.1.name');
    // The first text of an entry with only hidden fields is none.
    expect(firstTextOf(shape, { education: [{ start_date: '2015' }] }, 'education.0')).toBeNull();
  });

  it('never writes a text the page has no place for', () => {
    const state = startDraft(shape, { content: now, revision: 1 });
    expect(setText(state, ['experience.0.location'], 'York', { time: 1 })).toBe(state);
    expect(setText(state, ['experience.0.title'], 'Lead', { time: 1 })).not.toBe(state);
  });

  it('keeps the hidden fields of an entry that is kept when another is added and removed', () => {
    const state = startDraft(shape, { content: now, revision: 1 });
    const added = addEntry(state, 'experience.0').state;
    const out = cleaned(shape, added.now) as { experience: Record<string, unknown>[] };
    expect(out.experience).toHaveLength(1);
    expect(out.experience[0].location).toBe('Leeds');
    expect((added.now as { projects: unknown[] }).projects[0]).toEqual({ name: 'Lantern', url: 'https://lantern.example.com' });
  });
});
