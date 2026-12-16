// Every section of the Profile page, driven from one complete invented profile and from the
// descriptions the forms are built from: add, change, remove, refused input, a failed save, a
// lost answer.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, within } from '@testing-library/react';
import { renderProfile } from '@/test/profile-harness';
import { FULL } from '@/test/profile-fixture';
import { fake } from '@/test/fake-api';
import { SECTIONS } from '@/components/profile/section-defs';
import { listOf, shownFields, type AnySection, type Entry } from '@/components/profile/form-model';

vi.mock('@/services/api', async () => await import('@/test/fake-api'));
vi.mock('@/components/PhotoUpload', () => ({ PhotoUpload: () => null }));
vi.mock('@/hooks/use-settings', () => ({ useApiKeyStatuses: () => ({ data: [] }) }));

const settle = () => act(() => new Promise((r) => setTimeout(r, 10)));
const click = (name: string | RegExp, within_: HTMLElement | Document = document.body) =>
  fireEvent.click(within(within_ as HTMLElement).getByRole('button', { name }));
const stored = (def: AnySection) => (FULL as unknown as Record<string, unknown>)[def.key];
const entries = (def: AnySection) => listOf(stored(def));

beforeEach(async () => {
  renderProfile(FULL);
  await screen.findByText('Basics');
});

// What is typed into every field of a form, and the value that should be saved from it.
function fill(form: HTMLElement, def: AnySection, tag: string): Entry {
  const expected: Entry = {};
  for (const [name, spec] of shownFields(def)) {
    if (spec.kind === 'bool') continue;
    const field = within(form).getByLabelText(spec.label);
    if (spec.kind === 'lines') {
      fireEvent.change(field, { target: { value: `${tag} one\n${tag} two` } });
      expected[name] = [`${tag} one`, `${tag} two`];
    } else {
      fireEvent.change(field, { target: { value: `${tag} ${spec.label}` } });
      expected[name] = `${tag} ${spec.label}`;
    }
  }
  return expected;
}
const save = (form: HTMLElement) => fireEvent.click(within(form).getByRole('button', { name: 'Save' }));
const formNamed = (name: string) => screen.getByRole('form', { name });
const firstTextField = (def: AnySection) => shownFields(def).find(([, s]) => s.kind === 'text')![0];

describe.each(SECTIONS.filter((d) => d.kind === 'list'))('$title', (def) => {
  const first = () => entries(def)[0];
  const label = () => def.label(first());
  const last = def.addAt === 'last' ? entries(def).length : 0;

  it('shows the entry with its buttons, always visible and named after it', () => {
    for (const verb of ['Edit', 'Remove']) {
      expect(screen.getByRole('button', { name: `${verb} ${label()}` })).toBeEnabled();
    }
    expect(screen.getByRole('button', { name: `Add ${def.noun}` })).toBeEnabled();
  });

  it('adds an entry, first or last as the section says', async () => {
    click(`Add ${def.noun}`);
    const form = formNamed(`Add ${def.noun}`);
    const typed = fill(form, def, 'New');
    save(form);
    await settle();
    expect(fake.calls).toHaveLength(1);
    const { base, value } = fake.calls[0];
    expect(base).toEqual(entries(def));
    const sent = value as Entry[];
    expect(sent).toHaveLength(entries(def).length + 1);
    expect(sent[last]).toEqual(typed);
    expect(sent.filter((_, i) => i !== last)).toEqual(entries(def));
    expect(screen.queryByRole('form')).toBeNull();
    expect(screen.getAllByText(/New /).length).toBeGreaterThan(0);
  });

  it('changes an entry: every field can be typed in, and what is not shown stays', async () => {
    click(`Edit ${label()}`);
    const form = formNamed(`Edit ${label()}`);
    const typed = fill(form, def, 'Changed');
    save(form);
    await settle();
    const sent = fake.calls[0].value as Entry[];
    expect(sent[0]).toEqual({ ...first(), ...typed });
    expect(sent.slice(1)).toEqual(entries(def).slice(1));
    expect(screen.queryByRole('form')).toBeNull();
  });

  it('shows the stored values in the form and sends them back unchanged when nothing is typed', async () => {
    click(`Edit ${label()}`);
    const form = formNamed(`Edit ${label()}`);
    for (const [name, spec] of shownFields(def)) {
      const value = (first() as Entry)[name];
      const field = within(form).getByLabelText(spec.label);
      if (spec.kind === 'bool') expect((field as HTMLInputElement).checked).toBe(value === true);
      else expect((field as HTMLInputElement).value).toBe(Array.isArray(value) ? value.join('\n') : String(value));
    }
    save(form);
    await settle();
    expect(fake.calls[0].value).toEqual(entries(def));
  });

  it('removes an entry after asking, naming it', async () => {
    click(`Remove ${label()}`);
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText(`Remove ${label()}?`)).toBeInTheDocument();
    click('Cancel', dialog);
    await settle();
    expect(fake.calls).toHaveLength(0);
    click(`Remove ${label()}`);
    click('Remove', screen.getByRole('dialog'));
    await settle();
    expect(fake.calls[0].base).toEqual(entries(def));
    expect(fake.calls[0].value).toEqual(entries(def).slice(1));
  });

  it('shows refused input beside its field, keeps what was typed and moves focus there', async () => {
    const name = firstTextField(def);
    const spec = def.fields[name]!;
    fake.plans.push({ kind: 'status', status: 422, detail: [{ loc: [last, name], msg: 'Enter a real value here.' }, { loc: [last], msg: 'Something is wrong with the entry.' }] });
    click(`Add ${def.noun}`);
    const form = formNamed(`Add ${def.noun}`);
    fill(form, def, 'Bad');
    save(form);
    await settle();
    const field = within(form).getByLabelText(spec.label);
    expect(field).toHaveAttribute('aria-invalid', 'true');
    const message = within(form).getByText('Enter a real value here.');
    expect(field.getAttribute('aria-describedby')).toContain(message.id);
    expect(document.activeElement).toBe(field);
    expect(field).toHaveValue(`Bad ${spec.label}`);
    // A problem for no shown field stands at the top of the form.
    expect(within(within(form).getByRole('alert')).getByText('Something is wrong with the entry.')).toBeInTheDocument();
    expect(fake.data).toEqual(FULL);
    // The person fixes it and saves again: the old problem does not hold the form.
    fireEvent.change(field, { target: { value: 'Fixed' } });
    save(form);
    await settle();
    expect(screen.queryByRole('form')).toBeNull();
  });

  it('keeps the form open and says why when a save fails', async () => {
    fake.plans.push({ kind: 'status', status: 404, detail: 'No profile yet.' });
    click(`Edit ${label()}`);
    const form = formNamed(`Edit ${label()}`);
    const name = firstTextField(def);
    fireEvent.change(within(form).getByLabelText(def.fields[name]!.label), { target: { value: 'Typed' } });
    save(form);
    await settle();
    expect(within(within(form).getByRole('alert')).getByText('No profile yet.')).toBeInTheDocument();
    expect(within(form).getByLabelText(def.fields[name]!.label)).toHaveValue('Typed');
    expect(within(form).getByRole('button', { name: 'Save' })).toBeEnabled();
  });

  it('on a lost answer says it is not known, and saving again sends the same save first', async () => {
    fake.plans.push({ kind: 'lost-applied' });
    click(`Add ${def.noun}`);
    const form = formNamed(`Add ${def.noun}`);
    const typed = fill(form, def, 'Lost');
    save(form);
    await settle();
    expect(within(form).getByText(/not known whether this was saved\. Saving again is safe\./)).toBeInTheDocument();
    // It was written, though the answer never came. The person types a little more.
    expect(listOf(fake.section(def.key))).toHaveLength(entries(def).length + 1);
    const name = firstTextField(def);
    fireEvent.change(within(form).getByLabelText(def.fields[name]!.label), { target: { value: 'More text' } });
    save(form);
    await settle();
    expect(fake.calls).toHaveLength(3);
    expect(fake.calls[1]).toEqual(fake.calls[0]);
    // The unanswered save was written, so the new text is an edit of that entry: no duplicate, no conflict.
    const sent = fake.calls[2].value as Entry[];
    expect(sent).toHaveLength(entries(def).length + 1);
    expect(sent[last]).toEqual({ ...typed, [name]: 'More text' });
    expect(listOf(fake.section(def.key))).toEqual(sent);
    expect(screen.queryByRole('form')).toBeNull();
  });

  it('on a lost answer that was not written, saving again writes it once', async () => {
    fake.plans.push({ kind: 'lost' });
    click(`Edit ${label()}`);
    const form = formNamed(`Edit ${label()}`);
    const typed = fill(form, def, 'Once');
    save(form);
    await settle();
    expect(within(form).getByText(/not known whether this was saved/)).toBeInTheDocument();
    save(form);
    await settle();
    expect(fake.calls).toHaveLength(3);
    expect(listOf(fake.section(def.key))[0]).toEqual({ ...first(), ...typed });
    expect(listOf(fake.section(def.key))).toHaveLength(entries(def).length);
  });
});

describe('Basics', () => {
  const def = SECTIONS[0];
  const open = () => {
    click('Edit basics');
    return formNamed('Edit basics');
  };

  it('is always on the page, with the stored values', () => {
    expect(screen.getByText('Jane Q. Example')).toBeInTheDocument();
  });

  it('shows every field in one form and saves what is typed with the rest unchanged', async () => {
    const form = open();
    const typed = fill(form, def, 'New');
    expect(within(form).getByLabelText('Summary').tagName).toBe('TEXTAREA');
    save(form);
    await settle();
    expect(fake.calls[0].base).toEqual(FULL.basics);
    expect(fake.calls[0].value).toEqual({ ...FULL.basics, ...typed });
    expect(screen.queryByRole('form')).toBeNull();
    expect(screen.getByText('New Name')).toBeInTheDocument();
  });

  it('sends back what was stored when nothing is typed, unknown fields included', async () => {
    cleanup();
    fake.setSection('basics', { ...FULL.basics, pronouns: 'they/them', phone: null });
    renderProfile();
    await settle();
    const form = open();
    fireEvent.change(within(form).getByLabelText('Name'), { target: { value: 'Jane R. Example' } });
    save(form);
    await settle();
    expect(fake.calls[0].value).toEqual({ ...FULL.basics, pronouns: 'they/them', phone: null, name: 'Jane R. Example' });
  });

  it('shows refused input beside the field', async () => {
    fake.plans.push({ kind: 'status', status: 422, detail: [{ loc: ['email'], msg: 'This is not an email address.' }] });
    const form = open();
    fireEvent.change(within(form).getByLabelText('Email'), { target: { value: 'nope' } });
    save(form);
    await settle();
    const field = within(form).getByLabelText('Email');
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(field.getAttribute('aria-describedby')).toContain(within(form).getByText('This is not an email address.').id);
    expect(document.activeElement).toBe(field);
    expect(field).toHaveValue('nope');
  });

  it('keeps the form open when a save fails', async () => {
    fake.plans.push({ kind: 'status', status: 404, detail: 'No profile yet.' });
    const form = open();
    fireEvent.change(within(form).getByLabelText('Name'), { target: { value: 'X' } });
    save(form);
    await settle();
    expect(within(form).getByText('No profile yet.')).toBeInTheDocument();
    expect(within(form).getByLabelText('Name')).toHaveValue('X');
  });

  it('on a lost answer, saving again after more typing sends the first save again, then the whole text', async () => {
    fake.plans.push({ kind: 'lost-applied' });
    const form = open();
    fireEvent.change(within(form).getByLabelText('Name'), { target: { value: 'First' } });
    save(form);
    await settle();
    expect(within(form).getByText(/not known whether this was saved/)).toBeInTheDocument();
    fireEvent.change(within(form).getByLabelText('Title'), { target: { value: 'Second' } });
    save(form);
    await settle();
    expect(fake.calls[1]).toEqual(fake.calls[0]);
    expect(fake.section('basics')).toEqual({ ...FULL.basics, name: 'First', title: 'Second' });
    expect(screen.queryByRole('form')).toBeNull();
  });
});

describe('Sections without entries', () => {
  it('say so in a sentence and offer Add', async () => {
    cleanup();
    fake.reset({});
    renderProfile();
    await screen.findAllByText(/No skills yet/);
    for (const def of SECTIONS.filter((d) => d.kind === 'list')) {
      expect(screen.getByText(def.empty)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: `Add ${def.noun}` })).toBeEnabled();
    }
  });
});
