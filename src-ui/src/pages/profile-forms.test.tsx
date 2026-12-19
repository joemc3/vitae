// What happens around the forms: somebody else's change, text that must not be lost, what
// re-synthesizing may do while a form is open, and a server that does not answer.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { renderProfile } from '@/test/profile-harness';
import { FULL } from '@/test/profile-fixture';
import { fake, synthesizeProfile } from '@/test/fake-api';
import { SynthesisProvider } from '@/contexts/synthesis-context';
import { ProfileFormsProvider } from '@/contexts/profile-forms-context';
import { ChatsProvider } from '@/contexts/chats-context';
import { DraftsProvider } from '@/contexts/drafts-context';
import { RefineProvider } from '@/contexts/refine-context';
import { AppLayout } from '@/layouts/app-layout';
import ProfilePage from '@/pages/profile';
import type { Education, Experience } from '@/types/api';

vi.mock('@/services/api', async () => await import('@/test/fake-api'));
vi.mock('@/components/PhotoUpload', () => ({ PhotoUpload: () => null }));
vi.mock('@/hooks/use-settings', () => ({
  useApiKeyStatuses: () => ({ data: [{ provider: 'anthropic', is_set: true, selected_model: 'claude-sonnet-5-5' }] }),
}));
const logout = vi.fn();
vi.mock('@/contexts/auth-context', () => ({ useAuth: () => ({ user: { email: 'jane@example.com' }, logout }) }));
vi.mock('@/hooks/use-theme', () => ({ useTheme: () => ({ theme: 'light', setTheme: () => {} }) }));

beforeAll(() => {
  // Radix Select needs these, which jsdom lacks.
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.releasePointerCapture = () => {};
  Element.prototype.scrollIntoView = () => {};
});

const settle = () => act(() => new Promise((r) => setTimeout(r, 10)));
const click = (name: string | RegExp, scope: HTMLElement = document.body) =>
  fireEvent.click(within(scope).getByRole('button', { name }));
const form = (name: string) => screen.getByRole('form', { name });
const type = (f: HTMLElement, label: string, value: string) =>
  fireEvent.change(within(f).getByLabelText(label), { target: { value } });
const save = (f: HTMLElement) => click('Save', f);
const edu: Education[] = FULL.education;

beforeEach(async () => {
  logout.mockReset();
  vi.useRealTimers();
  renderProfile(FULL);
  await screen.findByText('Basics');
});
afterEach(() => vi.restoreAllMocks());

describe('A section changed somewhere else', () => {
  it('keeps the typed text, shows what is stored now, and saves on the entry where it is now', async () => {
    click('Edit BSc at Fabrikam University');
    const f = form('Edit BSc at Fabrikam University');
    type(f, 'Notes', 'My own note');
    // Another tab adds an entry in front of it.
    fake.setSection('education', [{ institution: 'Hooli College', degree: 'MA' }, ...edu]);
    save(f);
    await settle();
    expect(fake.calls).toHaveLength(1);
    const g = screen.getByRole('form'); // stands where the entry is now
    expect(within(g).getByText(/changed somewhere else since you opened it\. Nothing was saved\./)).toBeInTheDocument();
    expect(within(g).getByText(/saving changes this entry where it is now/)).toBeInTheDocument();
    expect(within(g).getByLabelText('Notes')).toHaveValue('My own note');
    // The card shows the new list.
    expect(screen.getByText('Hooli College')).toBeInTheDocument();
    expect(within(g).getByRole('button', { name: 'Save' })).toBeEnabled();

    save(g);
    await settle();
    expect(fake.calls[1].base).toEqual([{ institution: 'Hooli College', degree: 'MA' }, ...edu]);
    expect(fake.calls[1].value).toEqual([{ institution: 'Hooli College', degree: 'MA' }, { ...edu[0], notes: 'My own note' }]);
    expect(screen.queryByRole('form')).toBeNull();
  });

  it('when the entry itself was changed elsewhere, keeps editing it in place with the stored text beside the typed', async () => {
    click('Edit BSc at Fabrikam University');
    const f = form('Edit BSc at Fabrikam University');
    type(f, 'Notes', 'My own note');
    fake.setSection('education', [{ ...edu[0], degree: 'MSc' }]);
    save(f);
    await settle();
    const g = screen.getByRole('form');
    expect(within(g).getByText(/This entry was changed somewhere else\. Its stored text is shown beside the fields you changed\. Saving replaces it with what you typed\./)).toBeInTheDocument();
    expect(within(g).getByLabelText('Degree')).toHaveValue('MSc');
    save(g);
    await settle();
    expect(fake.calls[1].base).toEqual([{ ...edu[0], degree: 'MSc' }]);
    expect(fake.section('education')).toEqual([{ ...edu[0], degree: 'MSc', notes: 'My own note' }]);
  });

  it('shows the stored text beside a field both changed, and saves the typed text in place', async () => {
    click('Edit BSc at Fabrikam University');
    const f = form('Edit BSc at Fabrikam University');
    type(f, 'Notes', 'Mine');
    fake.setSection('education', [{ ...edu[0], notes: 'Theirs' }]);
    save(f);
    await settle();
    const g = screen.getByRole('form');
    expect(within(g).getByText(/Theirs/)).toBeInTheDocument();
    save(g);
    await settle();
    expect(fake.section('education')).toEqual([{ ...edu[0], notes: 'Mine' }]);
  });

  it('when the entry was changed and the list also grew, adds the typed text as a new entry', async () => {
    click('Edit BSc at Fabrikam University');
    const f = form('Edit BSc at Fabrikam University');
    type(f, 'Notes', 'My own note');
    fake.setSection('education', [{ ...edu[0], degree: 'MSc' }, { institution: 'Hooli College', degree: 'MA' }]);
    save(f);
    await settle();
    const g = screen.getByRole('form');
    expect(within(g).getByText(/was changed or removed in the meantime\. Saving adds your text as a new entry; what is stored stays\./)).toBeInTheDocument();
    save(g);
    await settle();
    expect((fake.section('education') as Education[]).length).toBe(3);
  });

  describe('when another entry stands where the edited one was', () => {
    const other = (n: string): Education => ({ institution: `Other ${n} College`, degree: `Dip ${n}` });
    const typedFallback = async (stored: Education[], base: Education[] | null) => {
      if (base) fake.setSection('education', base);
      cleanup();
      renderProfile({ ...FULL, education: base ?? edu });
      await screen.findByText('Basics');
      const title = `Edit ${(base ?? edu)[0].degree} at ${(base ?? edu)[0].institution}`;
      click(title);
      const f = form(title);
      type(f, 'Notes', 'My own note');
      fake.setSection('education', stored);
      save(f);
      await settle();
      const g = screen.getByRole('form');
      expect(within(g).getByText(/was changed or removed in the meantime/)).toBeInTheDocument();
      save(g);
      await settle();
      return fake.section('education') as Education[];
    };

    it('an entry removed and another added at the same place: nothing is overwritten', async () => {
      const a = edu[0];
      const [b, c] = [other('B'), other('C')];
      const d = other('D');
      const now = await typedFallback([d, b, c], [a, b, c]);
      expect(fake.calls[1].base).toEqual([d, b, c]);
      expect(now).toHaveLength(4);
      expect(now).toContainEqual(d);
      expect(now).toContainEqual({ ...a, notes: 'My own note' });
    });

    it('a one-entry list replaced by a different entry', async () => {
      const d = other('D');
      const now = await typedFallback([d], null);
      expect(now).toContainEqual(d);
      expect(now).toHaveLength(2);
    });

    it('the whole list replaced by one of the same length', async () => {
      const [b, c] = [other('B'), other('C')];
      const [x, y, z] = [other('X'), other('Y'), other('Z')];
      const now = await typedFallback([x, y, z], [edu[0], b, c]);
      expect(now).toEqual(expect.arrayContaining([x, y, z]));
      expect(now).toHaveLength(4);
    });
  });

  it('when the entry was removed, adds the typed text as a new entry', async () => {
    click('Edit BSc at Fabrikam University');
    const f = form('Edit BSc at Fabrikam University');
    type(f, 'Notes', 'My own note');
    fake.setSection('education', []);
    save(f);
    await settle();
    save(screen.getByRole('form'));
    await settle();
    expect(fake.section('education')).toEqual([{ ...edu[0], notes: 'My own note' }]);
  });

  it('in basics shows what is stored beside a field both changed, and then writes only what was typed', async () => {
    click('Edit basics');
    const f = form('Edit basics');
    type(f, 'Name', 'Mine');
    type(f, 'Location', 'Mine too');
    fake.setSection('basics', { ...FULL.basics, location: 'Theirs', title: 'Their title' });
    save(f);
    await settle();
    const g = screen.getByRole('form');
    expect(within(g).getByText('Stored now: Theirs')).toBeInTheDocument();
    expect(within(g).getByLabelText('Location')).toHaveValue('Mine too');
    // A field only the other tab changed shows what is stored now.
    expect(within(g).getByLabelText('Title')).toHaveValue('Their title');
    save(g);
    await settle();
    expect(fake.section('basics')).toEqual({ ...FULL.basics, name: 'Mine', location: 'Mine too', title: 'Their title' });
  });

  it('when what is stored cannot be loaded, says so and keeps the form', async () => {
    click('Edit BSc at Fabrikam University');
    const f = form('Edit BSc at Fabrikam University');
    type(f, 'Notes', 'My own note');
    fake.setSection('education', []);
    fake.reloadFails = true;
    save(f);
    await settle();
    expect(within(f).getByText(/Reload this page to see what is stored now\./)).toBeInTheDocument();
    expect(within(f).getByLabelText('Notes')).toHaveValue('My own note');
    expect(within(f).getByRole('button', { name: 'Save' })).toBeEnabled();
  });
});

describe('Text that was not touched', () => {
  it('is sent back exactly: a highlight with a line break stays one, a null stays null', async () => {
    cleanup();
    const jobs: Experience[] = [
      { company: 'Initech', title: 'Engineer', end_date: null, highlights: ['one\ntwo', 'three'], description: null },
    ];
    fake.reset({ experience: jobs });
    renderProfile();
    await screen.findByText('Basics');
    click('Edit Engineer at Initech');
    const f = form('Edit Engineer at Initech');
    type(f, 'Title', 'Lead');
    save(f);
    await settle();
    expect(fake.calls[0].value).toEqual([{ ...jobs[0], title: 'Lead' }]);
    expect((fake.calls[0].value as Experience[])[0].highlights).toEqual(['one\ntwo', 'three']);
    expect((fake.calls[0].value as Experience[])[0].end_date).toBeNull();
  });
});

describe('The work form', () => {
  it('says what the public page shows, and clears the end date when "I work here now" is ticked', async () => {
    click('Edit Staff Engineer at Northwind Traders');
    const f = form('Edit Staff Engineer at Northwind Traders');
    expect(within(f).getByText('The public page shows the highlights. The description is used for resumes, and the AI reads it when it writes for a job.')).toBeInTheDocument();
    expect(within(f).getByLabelText('End date')).toHaveValue('Dec 2018');
    fireEvent.click(within(f).getByLabelText('I work here now'));
    expect(within(f).getByLabelText('End date')).toHaveValue('');
    expect(within(f).getByLabelText('End date')).toBeDisabled();
    save(f);
    await settle();
    expect((fake.calls[0].value as Experience[])[0]).toMatchObject({ current: true, end_date: null });
  });
});

describe('Typed text is not lost', () => {
  const typeSomething = () => {
    click('Edit BSc at Fabrikam University');
    type(form('Edit BSc at Fabrikam University'), 'Notes', 'Unsaved words');
  };
  const keys = () => Object.keys(sessionStorage).filter((k) => k.includes('profile-forms'));

  it('survives leaving the Profile page inside the app and coming back', async () => {
    cleanup();
    fake.reset(FULL);
    const client = new QueryClient();
    const tree = (page: boolean) => (
      <QueryClientProvider client={client}>
        <SynthesisProvider>
          <ProfileFormsProvider personId="person-1">
            <RefineProvider>{page ? <ProfilePage /> : <p>another page</p>}</RefineProvider>
          </ProfileFormsProvider>
        </SynthesisProvider>
      </QueryClientProvider>
    );
    const view = render(tree(true));
    await screen.findByText('Basics');
    typeSomething();
    view.rerender(tree(false));
    expect(screen.queryByRole('form')).toBeNull();
    view.rerender(tree(true));
    expect(within(form('Edit BSc at Fabrikam University')).getByLabelText('Notes')).toHaveValue('Unsaved words');
  });

  it('survives a reload of the page, and a sign-in that ran out, for the same person', async () => {
    typeSomething();
    expect(keys()).toEqual(['vitae.profile-forms.person-1']);
    cleanup(); // the page is gone; the tab's storage is not
    renderProfile(undefined, 'person-1');
    await screen.findByText('Basics');
    expect(within(form('Edit BSc at Fabrikam University')).getByLabelText('Notes')).toHaveValue('Unsaved words');
  });

  it('keeps a save that was not answered over a reload: saving after it writes once', async () => {
    fake.plans.push({ kind: 'lost-applied' });
    click('Add award');
    const f = form('Add award');
    type(f, 'Title', 'Silver Anchor');
    save(f);
    await settle();
    cleanup();
    renderProfile(undefined, 'person-1');
    await screen.findByText('Basics');
    const again = form('Add award');
    expect(within(again).getByLabelText('Title')).toHaveValue('Silver Anchor');
    save(again);
    await settle();
    expect((fake.section('awards') as unknown[]).length).toBe(2);
    expect(screen.queryByRole('form')).toBeNull();
  });

  it('is never shown to another person, and is removed', async () => {
    typeSomething();
    cleanup();
    renderProfile(undefined, 'person-2');
    await screen.findByText('Basics');
    expect(screen.queryByRole('form')).toBeNull();
    expect(keys()).toEqual([]);
  });

  it('is removed from the storage when the form is saved or cancelled', async () => {
    typeSomething();
    click('Cancel');
    expect(keys()).toEqual([]);
  });

  it('breaks nothing when the storage is full or forbidden', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    typeSomething();
    save(form('Edit BSc at Fabrikam University'));
    await settle();
    expect(fake.calls).toHaveLength(1);
    expect(screen.queryByRole('form')).toBeNull();
  });

  describe('the browser\'s own warning', () => {
    const leave = () => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };

    it('appears when there is typed text', () => {
      typeSomething();
      expect(leave()).toBe(true);
    });

    it('does not appear for a form nobody typed in, or when nothing is open', () => {
      expect(leave()).toBe(false);
      click('Edit BSc at Fabrikam University');
      expect(leave()).toBe(false);
    });

    it('does not appear when the app itself leaves the page', () => {
      typeSomething();
      fake.leaving = true;
      expect(leave()).toBe(false);
    });
  });
});

describe('Log out', () => {
  async function layout() {
    cleanup();
    fake.reset(FULL);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <SynthesisProvider>
          <ProfileFormsProvider personId="person-1">
            <DraftsProvider personId="person-1">
            <ChatsProvider personId="person-1">
            <RefineProvider>
              <MemoryRouter initialEntries={['/app/profile']}>
                <Routes>
                  <Route path="/app" element={<AppLayout />}>
                    <Route path="profile" element={<ProfilePage />} />
                  </Route>
                </Routes>
              </MemoryRouter>
            </RefineProvider>
            </ChatsProvider>
            </DraftsProvider>
          </ProfileFormsProvider>
        </SynthesisProvider>
      </QueryClientProvider>
    );
    await screen.findByText('Basics');
  }
  const logOut = () => fireEvent.click(screen.getAllByRole('button', { name: 'Log out' })[0]);

  it('with unsaved text asks first, and goes on only when told to', async () => {
    await layout();
    click('Edit basics');
    type(form('Edit basics'), 'Name', 'Typed');
    logOut();
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('Log out with unsaved changes?')).toBeInTheDocument();
    expect(logout).not.toHaveBeenCalled();
    click('Stay signed in', dialog);
    expect(logout).not.toHaveBeenCalled();
    logOut();
    click('Log out and discard', screen.getByRole('dialog'));
    expect(logout).toHaveBeenCalledTimes(1);
  });

  it('with nothing unsaved logs out at once', async () => {
    await layout();
    click('Edit basics'); // open, but nothing typed
    logOut();
    expect(logout).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('Re-synthesize', () => {
  function chooseModel() {
    fireEvent.keyDown(screen.getByRole('combobox', { name: 'Model' }), { key: 'Enter' });
    fireEvent.keyDown(screen.getByRole('option', { name: /claude-sonnet-5-5/ }), { key: 'Enter' });
  }

  it('asks first, and starts only when told to', async () => {
    synthesizeProfile.mockClear();
    chooseModel();
    click('Re-synthesize');
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('This replaces your whole profile, including what you changed by hand.')).toBeInTheDocument();
    click('Cancel', dialog);
    expect(synthesizeProfile).not.toHaveBeenCalled();
    click('Re-synthesize');
    click('Replace my profile', screen.getByRole('dialog'));
    expect(synthesizeProfile).toHaveBeenCalledTimes(1);
    expect((synthesizeProfile.mock.calls[0] as unknown[])[0]).toEqual({ provider: 'anthropic' });
  });

  it('is off while a form is open, and says why', () => {
    chooseModel();
    expect(screen.getByRole('button', { name: 'Re-synthesize' })).toBeEnabled();
    click('Edit basics');
    expect(screen.getByRole('button', { name: 'Re-synthesize' })).toBeDisabled();
    expect(screen.getByText(/Re-synthesize is off while a form is open/)).toBeInTheDocument();
  });

  it('turns every editing action off while it runs, says so, and shows the server\'s error when it ends', async () => {
    chooseModel();
    let onEvent: (event: string, payload: Record<string, unknown>) => void = () => {};
    synthesizeProfile.mockImplementationOnce(((_: unknown, f: typeof onEvent) => {
      onEvent = f;
      return () => {};
    }) as never);
    click('Re-synthesize');
    click('Replace my profile', screen.getByRole('dialog'));
    expect(screen.getByText(/Editing is off until it is done/)).toBeInTheDocument();
    for (const b of screen.getAllByRole('button', { name: /^(Edit|Remove|Move|Add)\b/ })) expect(b).toBeDisabled();
    await act(async () =>
      onEvent('error', { message: 'Your profile was changed while this was running, so the new one was not saved. Start again if you still want to replace it.' })
    );
    expect(screen.getByText(/Your profile was changed while this was running/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Edit basics' })).toBeEnabled();
  });
});

describe('A server that does not answer', () => {
  // The reload after a refusal hangs: the buttons must still come back, after about 10 s.
  it('does not keep a form\'s buttons off for a reload that hangs', async () => {
    click('Edit BSc at Fabrikam University');
    const f = form('Edit BSc at Fabrikam University');
    type(f, 'Notes', 'Typed');
    fake.setSection('education', []);
    fake.reloadHangs = true;
    vi.useFakeTimers();
    save(f);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(within(f).getByRole('button', { name: 'Saving...' })).toBeDisabled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(within(f).getByRole('button', { name: 'Save' })).toBeEnabled();
    expect(within(f).getByText(/Reload this page to see what is stored now\./)).toBeInTheDocument();
    expect(within(f).getByLabelText('Notes')).toHaveValue('Typed');
  });

  it('does not keep a move\'s buttons off for a reload that hangs', async () => {
    fake.plans.push({ kind: 'lost' });
    fake.reloadHangs = true;
    vi.useFakeTimers();
    click('Move Staff Engineer at Northwind Traders down');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(11_000);
    });
    expect(screen.getByRole('button', { name: 'Edit Staff Engineer at Northwind Traders' })).toBeEnabled();
    expect(screen.getByText(/It is not known whether the change was saved/)).toBeInTheDocument();
  });
});

describe('Remove, move: other actions of a section', () => {
  it('are off while a form of that section is open, and on in other sections', () => {
    click('Edit Staff Engineer at Northwind Traders');
    expect(screen.getByRole('button', { name: 'Add position' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Remove Director of Platforms at Contoso Ltd' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Move Director of Platforms at Contoso Ltd up' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Add award' })).toBeEnabled();
    // Forms in different sections can be open together.
    click('Edit Golden Anchor');
    expect(screen.getAllByRole('form')).toHaveLength(2);
  });
});

describe('Fixes after review', () => {
  const refetch = async (client: { invalidateQueries: (o: { queryKey: string[] }) => Promise<void> }) => {
    await act(async () => {
      await client.invalidateQueries({ queryKey: ['profile'] });
    });
    await settle(); // the page hears of new data a tick later
  };

  it('typed back to the text from before a lost save, the last text is saved', async () => {
    const original = edu[0].notes!;
    fake.plans.push({ kind: 'lost-applied' });
    click('Edit BSc at Fabrikam University');
    const f = form('Edit BSc at Fabrikam University');
    type(f, 'Notes', 'B');
    save(f);
    await settle();
    type(f, 'Notes', original);
    save(f);
    await settle();
    expect((fake.section('education') as Education[])[0].notes).toBe(original);
  });

  it('typed back, in basics too', async () => {
    fake.plans.push({ kind: 'lost-applied' });
    click('Edit basics');
    const f = form('Edit basics');
    type(f, 'Title', 'B');
    save(f);
    await settle();
    type(f, 'Title', FULL.basics.title);
    save(f);
    await settle();
    expect((fake.section('basics') as { title: string }).title).toBe(FULL.basics.title);
  });

  it('Remove sends the list the dialog was opened on, so a changed list is refused and nothing else is removed', async () => {
    cleanup();
    fake.reset(FULL);
    const { queryClient } = renderProfile();
    await screen.findByText('Basics');
    click('Remove BSc at Fabrikam University');
    fake.setSection('education', [{ institution: 'Hooli College', degree: 'MA' }, ...edu]);
    await refetch(queryClient);
    click('Remove', screen.getByRole('dialog'));
    await settle();
    expect(fake.calls[0].base).toEqual(edu);
    expect(fake.section('education')).toHaveLength(2);
    expect(screen.getByText(/changed somewhere else/)).toBeInTheDocument();
  });

  it('an open edit form stays with its entry when the list is loaded again, and hides no other', async () => {
    cleanup();
    fake.reset(FULL);
    const { queryClient } = renderProfile();
    await screen.findByText('Basics');
    click('Edit BSc at Fabrikam University');
    fake.setSection('education', [{ institution: 'Hooli College', degree: 'MA' }, ...edu]);
    await refetch(queryClient);
    expect(screen.getByText('Hooli College')).toBeInTheDocument();
    expect(within(form('Edit BSc at Fabrikam University')).getByLabelText('Institution')).toHaveValue('Fabrikam University');
    expect(screen.getAllByRole('form')).toHaveLength(1);
  });

  it('an open edit form whose entry is gone stands at the top beside the full list, named after what it was', async () => {
    cleanup();
    fake.reset(FULL);
    const { queryClient } = renderProfile();
    await screen.findByText('Basics');
    click('Edit BSc at Fabrikam University');
    fake.setSection('education', [{ institution: 'Hooli College', degree: 'MA' }]);
    await refetch(queryClient);
    form('Edit BSc at Fabrikam University');
    expect(screen.getByText('Hooli College')).toBeInTheDocument();
  });

  it('sends back a field the app does not show or know, in basics and in an entry', async () => {
    cleanup();
    fake.reset({ ...FULL, basics: { ...FULL.basics, photo: 'p.jpg' } as never, education: [{ ...edu[0], extra: { a: 1 } } as never] });
    renderProfile();
    await screen.findByText('Basics');
    click('Edit basics');
    type(form('Edit basics'), 'Name', 'N');
    save(form('Edit basics'));
    await settle();
    expect(fake.calls[0].value).toMatchObject({ photo: 'p.jpg', name: 'N' });
    click('Edit BSc at Fabrikam University');
    type(form('Edit BSc at Fabrikam University'), 'Notes', 'N');
    save(form('Edit BSc at Fabrikam University'));
    await settle();
    expect((fake.calls[1].value as unknown[])[0]).toMatchObject({ extra: { a: 1 }, notes: 'N' });
  });

  describe('messages are where the person looks', () => {
    let scrolled: ReturnType<typeof vi.fn>;
    beforeEach(() => {
      scrolled = vi.fn();
      Element.prototype.scrollIntoView = scrolled;
    });
    afterEach(() => {
      Element.prototype.scrollIntoView = () => {};
    });

    it('a form\'s message stands right above Save and comes into view', async () => {
      fake.plans.push({ kind: 'lost' });
      click('Edit BSc at Fabrikam University');
      const f = form('Edit BSc at Fabrikam University');
      type(f, 'Notes', 'Typed');
      save(f);
      await settle();
      const alert = within(f).getByRole('alert');
      // The next thing after the message is the row with Save and Cancel.
      expect(alert.nextElementSibling).toContainElement(within(f).getByRole('button', { name: 'Save' }));
      expect(scrolled).toHaveBeenCalledWith({ block: 'nearest' });
      expect(scrolled.mock.contexts).toContain(alert.parentElement);
    });

    it('a failed move says so in view', async () => {
      fake.plans.push({ kind: 'lost' });
      click('Move Staff Engineer at Northwind Traders down');
      await settle();
      expect(screen.getByText(/not confirmed|not known/)).toBeInTheDocument();
      expect(scrolled).toHaveBeenCalledWith({ block: 'nearest' });
    });
  });
});

describe('Fixes after the second review', () => {
  const rerender = async (data = FULL) => {
    cleanup();
    sessionStorage.clear();
    const view = renderProfile(data);
    await screen.findByText('Basics');
    return view;
  };

  it('Cancel after a lost answer loads the profile again and refreshes what hangs on it', async () => {
    const { queryClient } = await rerender();
    const invalidated = vi.spyOn(queryClient, 'invalidateQueries');
    fake.plans.push({ kind: 'lost-applied' });
    click('Add award');
    const f = form('Add award');
    type(f, 'Title', 'Silver Anchor');
    save(f);
    await settle();
    const loads = fake.loads;
    click('Cancel', f);
    await settle();
    expect(fake.loads).toBeGreaterThan(loads);
    expect(screen.getByText(/Silver Anchor/)).toBeInTheDocument();
    const keys = invalidated.mock.calls.map((c) => (c[0] as { queryKey: string[] }).queryKey[0]);
    expect(keys).toEqual(expect.arrayContaining(['sites', 'resumes']));
  });

  it('Cancel says so when the profile cannot be loaded, and any other cancel asks nothing', async () => {
    await rerender();
    fake.plans.push({ kind: 'lost' });
    click('Add award');
    let f = form('Add award');
    type(f, 'Title', 'Silver Anchor');
    save(f);
    await settle();
    fake.reloadFails = true;
    click('Cancel', f);
    await settle();
    expect(screen.getByText('It is not known whether your last save was written. Reload this page when the server answers.')).toBeInTheDocument();
    fake.reloadFails = false;
    const loads = fake.loads;
    click('Add award');
    f = form('Add award');
    type(f, 'Title', 'Other');
    click('Cancel', f);
    await settle();
    expect(fake.loads).toBe(loads);
  });

  it('Cancel after a conflict that could not be followed by a reload tries again, and says so if it fails', async () => {
    await rerender();
    click('Edit BSc at Fabrikam University');
    const f = form('Edit BSc at Fabrikam University');
    type(f, 'Notes', 'Mine');
    fake.setSection('education', []);
    fake.reloadFails = true;
    save(f);
    await settle();
    click('Cancel', f);
    await settle();
    expect(screen.getByText(/This section was changed somewhere else, and the page may not show it\./)).toBeInTheDocument();
    expect(screen.queryByRole('form')).toBeNull();
  });

  it('in basics, text typed back to what it was before a conflict is saved', async () => {
    await rerender();
    click('Edit basics');
    const f = form('Edit basics');
    type(f, 'Title', 'Mine');
    fake.setSection('basics', { ...FULL.basics, title: 'Theirs' });
    save(f);
    await settle();
    type(screen.getByRole('form'), 'Title', FULL.basics.title);
    save(screen.getByRole('form'));
    await settle();
    expect((fake.section('basics') as { title: string }).title).toBe(FULL.basics.title);
  });

  it('in basics, what is stored stays beside the field when another conflict follows', async () => {
    await rerender();
    click('Edit basics');
    type(form('Edit basics'), 'Title', 'Mine');
    fake.setSection('basics', { ...FULL.basics, title: 'Theirs' });
    save(form('Edit basics'));
    await settle();
    fake.setSection('basics', { ...FULL.basics, title: 'Theirs', location: 'Elsewhere' });
    save(screen.getByRole('form'));
    await settle();
    expect(within(screen.getByRole('form')).getByText('Stored now: Theirs')).toBeInTheDocument();
  });

  it('unticking "I work here now" brings back the end date, unless one was typed since', async () => {
    await rerender();
    click('Edit Staff Engineer at Northwind Traders');
    const f = form('Edit Staff Engineer at Northwind Traders');
    fireEvent.click(within(f).getByLabelText('I work here now'));
    expect(within(f).getByLabelText('End date')).toHaveValue('');
    fireEvent.click(within(f).getByLabelText('I work here now'));
    expect(within(f).getByLabelText('End date')).toHaveValue('Dec 2018');
    fireEvent.click(within(f).getByLabelText('I work here now'));
    type(f, 'End date', 'Mar 2020');
    fireEvent.click(within(f).getByLabelText('I work here now'));
    expect(within(f).getByLabelText('End date')).toHaveValue('Mar 2020');
  });

  it('what ticking took away survives a reload of the page', async () => {
    await rerender();
    click('Edit Staff Engineer at Northwind Traders');
    fireEvent.click(within(form('Edit Staff Engineer at Northwind Traders')).getByLabelText('I work here now'));
    cleanup();
    renderProfile(undefined, 'person-1');
    await screen.findByText('Basics');
    const g = form('Edit Staff Engineer at Northwind Traders');
    fireEvent.click(within(g).getByLabelText('I work here now'));
    expect(within(g).getByLabelText('End date')).toHaveValue('Dec 2018');
  });

  it('a kept form of another shape is completed: no "undefined", no blank page', async () => {
    await rerender();
    sessionStorage.setItem(
      'vitae.profile-forms.person-1',
      JSON.stringify({
        awards: { mode: 'new', draft: { title: 'Kept', old_field: 'x', issuer: 5 }, seed: {}, target: {} },
        education: { mode: 'edit', index: 9, base: [], draft: {}, seed: {}, target: {} },
      })
    );
    cleanup();
    renderProfile(undefined, 'person-1');
    await screen.findByText('Basics');
    const g = form('Add award');
    expect(within(g).getByLabelText('Title')).toHaveValue('Kept');
    expect(g.textContent).not.toContain('undefined');
    expect(screen.queryByRole('form', { name: /Edit BSc/ })).toBeNull();
  });

  it('a refusal that says nothing about the earlier save keeps it and sends nothing more', async () => {
    await rerender();
    fake.plans.push({ kind: 'lost-applied' }, { kind: 'status', status: 401, detail: 'Signed out.' });
    click('Add award');
    const f = form('Add award');
    type(f, 'Title', 'Silver Anchor');
    save(f);
    await settle();
    save(f);
    await settle();
    expect(fake.calls).toHaveLength(2);
    expect(within(f).getByText('Signed out.')).toBeInTheDocument();
    save(f);
    await settle();
    expect((fake.section('awards') as unknown[]).length).toBe(2);
  });

  it('after a conflict an edit goes to the equal entry nearest to where it was', async () => {
    cleanup();
    renderProfile({ ...FULL, education: [edu[0], edu[0]] });
    await screen.findByText('Basics');
    fireEvent.click(screen.getAllByRole('button', { name: 'Edit BSc at Fabrikam University' })[1]);
    const f = form('Edit BSc at Fabrikam University');
    type(f, 'Notes', 'Second one');
    fake.setSection('education', [edu[0], edu[0], { ...edu[0], institution: 'Elsewhere' }]);
    save(f);
    await settle();
    save(screen.getByRole('form'));
    await settle();
    const list = fake.section('education') as Education[];
    expect(list[0].notes).toBe(edu[0].notes);
    expect(list[1].notes).toBe('Second one');
  });

  it.each(['error event', 'lost connection'])('a synthesis that ends in an %s loads the profile again', async (how) => {
    await rerender();
    let onEvent: (event: string, payload: Record<string, unknown>) => void = () => {};
    let lost: (message: string) => void = () => {};
    synthesizeProfile.mockImplementationOnce(((_: unknown, f: typeof onEvent, g: typeof lost) => {
      onEvent = f;
      lost = g;
      return () => {};
    }) as never);
    fireEvent.keyDown(screen.getByRole('combobox', { name: 'Model' }), { key: 'Enter' });
    fireEvent.keyDown(screen.getByRole('option', { name: /claude-sonnet-5-5/ }), { key: 'Enter' });
    click('Re-synthesize');
    click('Replace my profile', screen.getByRole('dialog'));
    const loads = fake.loads;
    await act(async () => (how === 'error event' ? onEvent('error', { message: 'It failed.' }) : lost('The connection was lost.')));
    await settle();
    expect(fake.loads).toBeGreaterThan(loads);
    expect(screen.getByText(/It failed\.|The connection was lost\./)).toBeInTheDocument();
  });
});
