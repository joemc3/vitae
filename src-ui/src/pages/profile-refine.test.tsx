// The text box that changes the profile in plain words, the proposal it brings, Accept and
// Discard, and the earlier versions at the foot of the page.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { renderProfile } from '@/test/profile-harness';
import { FULL } from '@/test/profile-fixture';
import {
  acceptRefinement,
  conflictOnPutBack,
  fake,
  getProfile,
  getProfileVersion,
  getProfileVersions,
  putBackVersion,
  PUT_BACK_CONFLICT,
  refineProfile,
  synthesizeProfile,
} from '@/test/fake-api';
import { SynthesisProvider } from '@/contexts/synthesis-context';
import { ProfileFormsProvider } from '@/contexts/profile-forms-context';
import { RefineProvider } from '@/contexts/refine-context';
import ProfilePage from '@/pages/profile';
import type { ProfileData } from '@/types/api';

vi.mock('@/services/api', async () => await import('@/test/fake-api'));
vi.mock('@/components/PhotoUpload', () => ({ PhotoUpload: () => null }));
const settings = vi.hoisted(() => ({
  statuses: [{ provider: 'anthropic', is_set: true, selected_model: 'claude-sonnet-5-5' }] as {
    provider: string;
    is_set: boolean;
    selected_model: string;
  }[],
}));
vi.mock('@/hooks/use-settings', () => ({ useApiKeyStatuses: () => ({ data: settings.statuses }) }));

beforeAll(() => {
  // Radix needs these, which jsdom lacks.
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.releasePointerCapture = () => {};
  Element.prototype.scrollIntoView = () => {};
});

type OnEvent = (event: string, payload: Record<string, unknown>) => void;
const abort = vi.fn();
const lastCall = () => refineProfile.mock.calls[refineProfile.mock.calls.length - 1] as unknown as [{ provider: string; instruction: string }, OnEvent, (m: string) => void];
const emit = (event: string, payload: Record<string, unknown>) => act(() => lastCall()[1](event, payload));

const settle = () => act(() => new Promise((r) => setTimeout(r, 10)));
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const box = () => screen.getByLabelText('What should change?') as HTMLTextAreaElement;
const type = (text: string) => fireEvent.change(box(), { target: { value: text } });
const ask = (text = 'Say it more plainly') => {
  type(text);
  click('Ask for a proposal');
};

const NOTE = 'There is no patent in this profile, so none was added.';
const proposal = (sections: Record<string, unknown> | null = null, note: string | null = NOTE) => ({
  base: structuredClone(FULL) as ProfileData,
  sections: sections ?? { basics: { ...FULL.basics, summary: 'Designs dependable systems.' } },
  note,
});

async function start(data: ProfileData = FULL) {
  const view = renderProfile(data);
  await screen.findByText('Basics');
  return view;
}

// Another page for the same person: what is open in a form is kept in the tab, so it is cleared.
async function restart() {
  cleanup();
  sessionStorage.clear();
  return start();
}

beforeEach(() => {
  settings.statuses = [{ provider: 'anthropic', is_set: true, selected_model: 'claude-sonnet-5-5' }];
  abort.mockReset();
  for (const f of [refineProfile, acceptRefinement, getProfileVersions, getProfileVersion, putBackVersion, synthesizeProfile]) f.mockReset();
  refineProfile.mockReturnValue(abort);
  synthesizeProfile.mockReturnValue(() => {});
  getProfileVersions.mockResolvedValue([]);
});
afterEach(() => vi.restoreAllMocks());

describe('Asking', () => {
  it('uses the one model that is set up, and sends the instruction and its provider', async () => {
    await start();
    expect(screen.getByRole('button', { name: 'Ask for a proposal' })).toBeDisabled(); // nothing typed
    ask('  Shorten my summary  ');
    expect(refineProfile).toHaveBeenCalledTimes(1);
    expect(lastCall()[0]).toEqual({ provider: 'anthropic', instruction: 'Shorten my summary' });
    // Re-synthesize uses that model too.
    expect(screen.getByRole('button', { name: /Re-synthesize/ })).toBeDisabled(); // while asking
  });

  it('chooses the model for Re-synthesize from the start when only one is set up', async () => {
    await start();
    expect(screen.getByRole('button', { name: /Re-synthesize/ })).toBeEnabled();
  });

  it('says where to set up a model when there is none', async () => {
    settings.statuses = [];
    await start();
    type('Anything');
    expect(screen.getByRole('link', { name: 'Settings' })).toHaveAttribute('href', '/app/settings');
    expect(screen.getByRole('button', { name: 'Ask for a proposal' })).toBeDisabled();
  });

  it('waits for a choice when two models are set up', async () => {
    settings.statuses = [
      { provider: 'anthropic', is_set: true, selected_model: 'claude-sonnet-5-5' },
      { provider: 'openrouter', is_set: true, selected_model: 'anthropic/claude-3.5-sonnet' },
    ];
    await start();
    type('Anything');
    expect(screen.getByRole('button', { name: 'Ask for a proposal' })).toBeDisabled();
    expect(screen.getByText('Choose a model at the top of the page first.')).toBeInTheDocument();
    const trigger = screen.getByRole('combobox', { name: 'Model' });
    fireEvent.keyDown(trigger, { key: 'Enter' });
    fireEvent.keyDown(screen.getByRole('option', { name: /openrouter/ }), { key: 'Enter' });
    expect(screen.getByRole('button', { name: 'Ask for a proposal' })).toBeEnabled();
    click('Ask for a proposal');
    expect(lastCall()[0].provider).toBe('openrouter');
  });

  it('shows the count only near the limit', async () => {
    await start();
    expect(box()).toHaveAttribute('maxlength', '4000');
    type('short');
    expect(screen.queryByText(/of 4,000 characters/)).toBeNull();
    type('x'.repeat(3700));
    expect(screen.getByText('3,700 of 4,000 characters')).toBeInTheDocument();
  });

  it('shows the work, says nothing is saved, and Stop ends it and keeps the instruction', async () => {
    await start();
    ask();
    expect(screen.getByRole('status')).toHaveTextContent('Starting...');
    emit('status', { message: 'Reading your profile' });
    expect(screen.getByRole('status')).toHaveTextContent('Reading your profile');
    expect(screen.getByText('Nothing is saved until you accept.')).toBeInTheDocument();
    expect(box()).toHaveAttribute('readonly');
    click('Stop');
    expect(abort).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Nothing is saved until you accept.')).toBeNull();
    expect(box()).toHaveValue('Say it more plainly');
    expect(screen.getByRole('button', { name: 'Ask for a proposal' })).toBeEnabled();
    // A late answer from the stopped request is ignored.
    emit('proposal', proposal());
    expect(screen.queryByRole('heading', { name: 'Proposed changes' })).toBeNull();
  });

  it('keeps the instruction when the AI answers with an error, and shows its sentence as text', async () => {
    await start();
    ask('Make it better');
    const sentence = 'The AI\'s answer could not be read. <img src=x onerror="alert(1)">';
    emit('error', { message: sentence });
    expect(screen.getByRole('alert')).toHaveTextContent(sentence);
    expect(document.querySelector('img')).toBeNull();
    expect(box()).toHaveValue('Make it better');
    expect(screen.getByRole('button', { name: 'Ask for a proposal' })).toBeEnabled();
  });

  it('says so when the stream just ends, or the request is refused', async () => {
    await start();
    ask();
    act(() => lastCall()[2]('The connection closed before the proposal came. Nothing was changed.'));
    expect(screen.getByRole('alert')).toHaveTextContent('The connection closed before the proposal came. Nothing was changed.');
    expect(box()).toHaveValue('Say it more plainly');
    click('Ask for a proposal');
    act(() => lastCall()[2]('Write what should change.'));
    expect(screen.getByRole('alert')).toHaveTextContent('Write what should change.');
  });

  it('is off, with the reason, while a form is open and while a synthesis runs, and a synthesis is off while asking', async () => {
    await start();
    click('Edit BSc at Fabrikam University');
    type('Anything');
    expect(screen.getByRole('button', { name: 'Ask for a proposal' })).toBeDisabled();
    expect(screen.getByText(/Asking is off while a form is open/)).toBeInTheDocument();

    await restart();
    click(/Re-synthesize/);
    click('Replace my profile');
    expect(synthesizeProfile).toHaveBeenCalledTimes(1);
    type('Anything');
    expect(screen.getByRole('button', { name: 'Ask for a proposal' })).toBeDisabled();
    expect(screen.getByText('Asking is off while a new profile is being made.')).toBeInTheDocument();

    await restart();
    ask();
    expect(screen.getByRole('button', { name: /Re-synthesize/ })).toBeDisabled();
    expect(screen.getByText('Re-synthesize is off while a proposal is being made.')).toBeInTheDocument();
  });

  it('adds to the Re-synthesize dialog that the profile now is kept under Earlier versions', async () => {
    await start();
    click(/Re-synthesize/);
    expect(screen.getByText(/is kept under "Earlier versions"/)).toBeInTheDocument();
  });
});

describe('A proposal', () => {
  it('shows what changed word by word, the sections that did not, and the note as text', async () => {
    await start();
    ask();
    const note = 'Added nothing <b>bold</b> about awards.';
    emit('proposal', proposal(undefined, note));
    const heading = screen.getByRole('heading', { name: 'Proposed changes' });
    expect(heading).toHaveFocus();
    expect(screen.getByText('You asked:')).toBeInTheDocument();
    const section = screen.getByRole('region', { name: 'Basics' });
    expect(within(section).getAllByText('Summary')).toHaveLength(2); // one for each side
    expect(section.querySelectorAll('del')).toHaveLength(1);
    expect(section.querySelector('del')).toHaveTextContent('Builds');
    expect(section.querySelectorAll('ins')).toHaveLength(1);
    expect(section.querySelector('ins')).toHaveTextContent('Designs');
    expect(screen.getByText(/Not changed: Skills, Experience/)).toBeInTheDocument();
    expect(screen.getByText('Note from the AI:')).toBeInTheDocument();
    expect(screen.getByText(note)).toBeInTheDocument();
    expect(document.querySelector('b')).toBeNull();
    // Nothing is stored by asking.
    expect(fake.calls).toEqual([]);
    expect(acceptRefinement).not.toHaveBeenCalled();
  });

  it('names added, removed, changed and moved entries and counts the unchanged ones', async () => {
    await start();
    ask();
    const [first, second] = FULL.experience;
    const added = { company: 'Wingtip', title: 'Founder', start_date: '2025' };
    emit(
      'proposal',
      proposal({
        experience: [{ ...second, title: 'Head of Platforms' }, added],
        awards: [],
      })
    );
    const experience = screen.getByRole('region', { name: 'Experience' });
    const rows = [...experience.querySelectorAll('li[data-row]')].map((li) => li.getAttribute('data-row'));
    expect(rows).toEqual(['removed', 'changed', 'added']);
    expect(within(experience).getByText('Changed')).toBeInTheDocument();
    expect(within(experience).getByText('Removed')).toBeInTheDocument();
    expect(within(experience).getByText('Added')).toBeInTheDocument();
    expect(within(experience).getByText(`Head of Platforms at Contoso Ltd`)).toBeInTheDocument();
    expect(within(experience).getByText(first.title)).toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: 'Awards' })).getByText('Removed')).toBeInTheDocument();
    // Both sides are named, for a phone.
    expect(within(experience).getAllByText(/^Now:/).length).toBeGreaterThan(0);
    expect(within(experience).getAllByText(/^Proposed:/).length).toBeGreaterThan(0);
  });

  it('says a position moved, and that a grouping set by hand is removed', async () => {
    await start();
    ask();
    const [first, second] = FULL.experience;
    emit('proposal', proposal({ experience: [second, { ...first, employer_group: null }] }));
    const experience = screen.getByRole('region', { name: 'Experience' });
    expect(within(experience).getByText('The grouping you set by hand is removed.')).toBeInTheDocument();
    expect(within(experience).getByText('Moved')).toBeInTheDocument();
  });

  it('says there is no change, with the note, and offers no Accept', async () => {
    await start();
    ask();
    emit('proposal', proposal({}, 'Nothing in the profile mentions a patent.'));
    expect(screen.getByRole('heading', { name: 'The AI proposed no change.' })).toBeInTheDocument();
    expect(screen.getByText('Nothing in the profile mentions a patent.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Accept' })).toBeNull();
    click('Discard');
    expect(box()).toHaveValue('Say it more plainly');
  });

  it('Discard throws it away and puts the instruction back in the box', async () => {
    await start();
    ask('Shorten my summary');
    emit('proposal', proposal());
    expect(screen.queryByLabelText('What should change?')).toBeNull();
    click('Discard');
    expect(screen.queryByRole('heading', { name: 'Proposed changes' })).toBeNull();
    expect(box()).toHaveValue('Shorten my summary');
    expect(acceptRefinement).not.toHaveBeenCalled();
  });

  it('is off for Accept, with the reason, while a form is open', async () => {
    await start();
    ask();
    emit('proposal', proposal());
    expect(screen.getByRole('button', { name: 'Accept' })).toBeEnabled();
    click('Edit BSc at Fabrikam University');
    expect(screen.getByRole('button', { name: 'Accept' })).toBeDisabled();
    expect(screen.getByText(/Accept is off while a form is open/)).toBeInTheDocument();
  });
});

describe('Accept', () => {
  const accept = async (sections = { basics: { ...FULL.basics, summary: 'Designs dependable systems.' } }) => {
    await start();
    ask('Say it more plainly');
    const sent = proposal(sections);
    emit('proposal', sent);
    return sent;
  };

  it('sends the profile and the sections as they came, then shows the new profile and says where the old one is', async () => {
    const sent = await accept();
    acceptRefinement.mockImplementation(async (body: { sections: Record<string, unknown> }) => {
      Object.assign(fake.data, structuredClone(body.sections));
      return getProfile();
    });
    click('Accept');
    await settle();
    expect(acceptRefinement).toHaveBeenCalledTimes(1);
    expect(acceptRefinement.mock.calls[0][0]).toEqual({ base: sent.base, sections: sent.sections });
    expect(screen.getByText(/Designs dependable systems\./)).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Proposed changes' })).toBeNull();
    const done = screen.getByText(/Your profile was changed as proposed\./);
    expect(done).toHaveTextContent('"Earlier versions"');
    expect(done).toHaveFocus();
    expect(done).toHaveAttribute('role', 'status');
    expect(box()).toHaveValue('');
    expect(getProfileVersions.mock.calls.length).toBeGreaterThan(1); // the list is asked for again
  });

  it('on 409 says so, keeps the proposal readable and asks again with the same instruction', async () => {
    await accept();
    acceptRefinement.mockRejectedValue({
      response: { status: 409, data: { detail: 'Your profile was changed since this was proposed. Nothing was saved.' } },
    });
    click('Accept');
    await settle();
    expect(screen.getByRole('alert')).toHaveTextContent('Your profile was changed since this was proposed. Nothing was saved.');
    expect(screen.getByRole('heading', { name: 'Proposed changes' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Basics' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Accept' })).toBeNull();
    click('Ask again');
    expect(refineProfile).toHaveBeenCalledTimes(2);
    expect(lastCall()[0].instruction).toBe('Say it more plainly');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('after an Accept nobody answered, a 409 does not claim that nothing was saved', async () => {
    await accept();
    acceptRefinement.mockRejectedValueOnce(new Error('Network Error'));
    click('Accept');
    await settle();
    acceptRefinement.mockRejectedValue({
      response: { status: 409, data: { detail: 'Your profile was changed since this was proposed. Nothing was saved.' } },
    });
    click('Accept');
    await settle();
    expect(screen.getByRole('alert')).toHaveTextContent(
      'This try saved nothing; the one before it may have been saved. Look at your profile below.'
    );
    expect(screen.getByRole('alert')).not.toHaveTextContent('Nothing was saved.');
  });

  it('on 422 or another refusal says why and stays', async () => {
    await accept();
    acceptRefinement.mockRejectedValue({ response: { status: 422, data: { detail: 'Website: write a web address.' } } });
    click('Accept');
    await settle();
    expect(screen.getByRole('alert')).toHaveTextContent('Website: write a web address.');
    expect(screen.getByRole('button', { name: 'Accept' })).toBeEnabled();
    expect(screen.getByRole('heading', { name: 'Proposed changes' })).toBeInTheDocument();

    acceptRefinement.mockRejectedValue({ response: { status: 404, data: {} } });
    click('Accept');
    await settle();
    expect(screen.getByRole('alert')).toHaveTextContent('The proposal could not be saved. Nothing was changed.');
  });

  it('with no answer, or a server error, says it is not known, and accepting again is safe', async () => {
    await accept();
    acceptRefinement.mockRejectedValueOnce(new Error('Network Error'));
    click('Accept');
    await settle();
    const sentence = 'It is not known whether this was saved. Accepting again is safe.';
    expect(screen.getByRole('alert')).toHaveTextContent(sentence);
    expect(screen.getByRole('button', { name: 'Accept' })).toBeEnabled();

    acceptRefinement.mockRejectedValueOnce({ response: { status: 502, data: '<html>Bad gateway</html>' } });
    click('Accept');
    await settle();
    expect(screen.getByRole('alert')).toHaveTextContent(sentence);

    acceptRefinement.mockImplementation(async () => getProfile());
    click('Accept');
    await settle();
    expect(acceptRefinement).toHaveBeenCalledTimes(3);
    expect(acceptRefinement.mock.calls[2][0]).toEqual(acceptRefinement.mock.calls[0][0]);
    expect(screen.queryByRole('heading', { name: 'Proposed changes' })).toBeNull();
    // After doubt the page does not claim to know that a version was kept just now.
    expect(screen.getByText(/Your profile is now as proposed\./)).toHaveFocus();
  });

  it('cannot be pressed twice while it is on its way', async () => {
    await accept();
    let finish: (v: unknown) => void = () => {};
    acceptRefinement.mockReturnValue(new Promise((r) => (finish = r)));
    click('Accept');
    expect(screen.getByRole('button', { name: 'Accept' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Discard' })).toBeDisabled();
    expect(screen.getByText('Saving...')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Re-synthesize/ })).toBeDisabled();
    await act(async () => finish(await getProfile()));
    expect(acceptRefinement).toHaveBeenCalledTimes(1);
  });
});

describe('Focus', () => {
  it('goes to the box after Discard and Stop, and to Stop while asking, also for Ask again', async () => {
    await start();
    ask();
    expect(screen.getByRole('button', { name: 'Stop' })).toHaveFocus();
    click('Stop');
    expect(box()).toHaveFocus();
    click('Ask for a proposal');
    emit('proposal', proposal());
    click('Discard');
    expect(box()).toHaveFocus();

    click('Ask for a proposal');
    emit('proposal', proposal());
    acceptRefinement.mockRejectedValue({ response: { status: 409, data: {} } });
    click('Accept');
    await settle();
    click('Ask again');
    expect(screen.getByRole('button', { name: 'Stop' })).toHaveFocus();
  });
});

describe('Leaving the page, and other people', () => {
  const tree = (client: QueryClient, page: boolean, person = 'person-1') => (
    <QueryClientProvider client={client}>
      <SynthesisProvider>
        <ProfileFormsProvider personId={person}>
          <RefineProvider key={person}>
            <MemoryRouter>{page ? <ProfilePage /> : <p>another page</p>}</MemoryRouter>
          </RefineProvider>
        </ProfileFormsProvider>
      </SynthesisProvider>
    </QueryClientProvider>
  );

  it('keeps the request, the proposal that arrives while away, and the instruction', async () => {
    fake.reset(FULL);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = render(tree(client, true));
    await screen.findByText('Basics');
    ask('Shorten my summary');
    view.rerender(tree(client, false));
    expect(abort).not.toHaveBeenCalled(); // leaving the page does not end it
    emit('status', { message: 'Reading your profile' });
    view.rerender(tree(client, true));
    expect(screen.getByRole('status')).toHaveTextContent('Reading your profile');
    expect(box()).toHaveValue('Shorten my summary');

    view.rerender(tree(client, false));
    emit('proposal', proposal());
    view.rerender(tree(client, true));
    const heading = screen.getByRole('heading', { name: 'Proposed changes' });
    expect(heading).not.toHaveFocus(); // it was not new to this page
    expect(screen.getByRole('region', { name: 'Basics' })).toBeInTheDocument();

    view.rerender(tree(client, false));
    view.rerender(tree(client, true));
    expect(screen.getByRole('heading', { name: 'Proposed changes' })).toBeInTheDocument();
  });

  it('never shows one person the instruction, the request or the proposal of another', async () => {
    const view = await start();
    ask('Shorten my summary');
    emit('proposal', proposal());
    expect(screen.getByRole('heading', { name: 'Proposed changes' })).toBeInTheDocument();
    view.again('person-2');
    await screen.findByText('Basics');
    expect(screen.queryByRole('heading', { name: 'Proposed changes' })).toBeNull();
    expect(box()).toHaveValue('');
    expect(abort).toHaveBeenCalled(); // the first person's request ends
    expect(sessionStorage.length).toBe(0);
    expect(Object.keys(localStorage).filter((k) => k !== 'authToken')).toEqual([]);
  });

  it('writes nothing to the browser storage', async () => {
    await start();
    ask('Shorten my summary');
    emit('proposal', proposal());
    const kept = JSON.stringify([sessionStorage, localStorage].map((s) => Object.entries(s)));
    expect(kept).not.toContain('Shorten my summary');
    expect(kept).not.toContain('Designs dependable');
  });
});

describe('Earlier versions', () => {
  const versions = [
    { id: 'v2', reason: 'refine', created_at: '2026-12-10T09:30:00Z' },
    { id: 'v1', reason: 'synthesize', created_at: '2026-12-01T08:00:00Z' },
    { id: 'v0', reason: 'put_back', created_at: '2026-11-20T08:00:00Z' },
  ];
  const older: ProfileData = { ...structuredClone(FULL), basics: { ...FULL.basics, summary: 'Wrote dependable systems.' } };
  const detail = (data: ProfileData = older) => getProfileVersion.mockResolvedValue({ ...versions[0], data });
  const putButtons = () => screen.getAllByRole('button', { name: /^Put back the version of/ });

  it('shows nothing when there are none', async () => {
    await start();
    await settle();
    expect(screen.queryByText('Earlier versions')).toBeNull();
  });

  it('lists date and reason, newest first', async () => {
    getProfileVersions.mockResolvedValue(versions);
    await start();
    await screen.findByText('Earlier versions');
    expect(screen.getByText('Before a change you accepted')).toBeInTheDocument();
    expect(screen.getByText('Before Re-synthesize')).toBeInTheDocument();
    expect(screen.getByText('Before an earlier version was put back')).toBeInTheDocument();
    expect(putButtons()).toHaveLength(3);
  });

  it('tells two versions of the same minute apart by their seconds', async () => {
    getProfileVersions.mockResolvedValue([
      { id: 'a', reason: 'refine', created_at: '2026-12-10T09:30:45Z' },
      { id: 'b', reason: 'refine', created_at: '2026-12-10T09:30:12Z' },
    ]);
    await start();
    await screen.findByText('Earlier versions');
    const names = putButtons().map((b) => b.getAttribute('aria-label'));
    expect(new Set(names).size).toBe(2);
  });

  it('tells versions of the same second apart by number, newest first', async () => {
    getProfileVersions.mockResolvedValue([
      { id: 'a', reason: 'refine', created_at: '2026-12-10T09:30:45.900Z' },
      { id: 'b', reason: 'refine', created_at: '2026-12-10T09:30:45.100Z' },
      { id: 'c', reason: 'synthesize', created_at: '2026-12-01T08:00:00Z' },
    ]);
    await start();
    await screen.findByText('Earlier versions');
    const names = putButtons().map((b) => b.getAttribute('aria-label') ?? '');
    expect(new Set(names).size).toBe(3);
    expect(names[0]).toMatch(/\(1 of 2, newest first\)$/);
    expect(names[1]).toMatch(/\(2 of 2, newest first\)$/);
    expect(names[2]).not.toMatch(/of 2/);
  });

  it('says it cannot load the list, and leaves the rest of the page alone', async () => {
    getProfileVersions.mockRejectedValue(new Error('Network Error'));
    await start();
    expect(await screen.findByText('The earlier versions of your profile could not be loaded.')).toBeInTheDocument();
    expect(screen.getByText('Basics')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Ask for a proposal' })).toBeInTheDocument();
  });

  it('shows what would change, current on the left, and puts the version back', async () => {
    getProfileVersions.mockResolvedValue(versions);
    detail();
    await start();
    await screen.findByText('Earlier versions');
    fireEvent.click(putButtons()[0]);
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByRole('region', { name: 'Basics' });
    expect(getProfileVersion).toHaveBeenCalledWith('v2');
    expect(dialog.querySelector('del')).toHaveTextContent('Builds');
    expect(dialog.querySelector('ins')).toHaveTextContent('Wrote');
    expect(within(dialog).getAllByText('That version').length).toBeGreaterThan(0);

    putBackVersion.mockImplementation(async () => {
      fake.data = structuredClone(older);
      return getProfile();
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Put this version back' }));
    await settle();
    // It says what the dialog compared with, so that a change made elsewhere is not replaced unseen.
    expect(putBackVersion).toHaveBeenCalledWith('v2', FULL);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByText(/Wrote dependable systems\./)).toBeInTheDocument();
    await settle();
    expect(screen.getByText(/That version was put back\./)).toHaveFocus(); // not the button that opened the dialog
  });

  it('after a put back nobody answered, and the profile now being that version, says only that it is done', async () => {
    getProfileVersions.mockResolvedValue(versions);
    detail();
    await start();
    await screen.findByText('Earlier versions');
    fireEvent.click(putButtons()[0]);
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByRole('region', { name: 'Basics' });
    putBackVersion.mockImplementation(async () => {
      fake.data = structuredClone(older); // it was written, the answer was lost
      throw new Error('Network Error');
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Put this version back' }));
    await settle();
    await settle();
    expect(within(dialog).getByText('That version is now your profile.')).toBeInTheDocument();
    expect(within(dialog).queryByText(/not known whether/)).toBeNull();
    expect(within(dialog).queryByText(/Nothing would change/)).toBeNull();
    expect(within(dialog).queryByRole('button', { name: 'Put this version back' })).toBeNull();
    // The dialog's own X is named Close too; the footer one comes first.
    fireEvent.click(within(dialog).getAllByRole('button', { name: 'Close' })[0]);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('says when there is no difference, and offers nothing to put back', async () => {
    getProfileVersions.mockResolvedValue(versions);
    detail(FULL);
    await start();
    await screen.findByText('Earlier versions');
    fireEvent.click(putButtons()[0]);
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText(/This version is the same as your profile now/)).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Put this version back' })).toBeDisabled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(putBackVersion).not.toHaveBeenCalled();
  });

  it('says what failed: a refusal, and no answer (where trying again is safe)', async () => {
    getProfileVersions.mockResolvedValue(versions);
    detail();
    await start();
    await screen.findByText('Earlier versions');
    fireEvent.click(putButtons()[0]);
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByRole('region', { name: 'Basics' });
    const put = () => fireEvent.click(within(dialog).getByRole('button', { name: 'Put this version back' }));

    putBackVersion.mockRejectedValue({ response: { status: 404, data: { detail: 'That version was not found.' } } });
    put();
    await settle();
    expect(within(dialog).getByRole('alert')).toHaveTextContent('That version was not found.');

    putBackVersion.mockRejectedValue(new Error('Network Error'));
    put();
    await settle();
    expect(within(dialog).getByRole('alert')).toHaveTextContent(
      'It is not known whether this was put back. Putting it back again is safe.'
    );
    expect(within(dialog).getByRole('button', { name: 'Put this version back' })).toBeEnabled();
  });

  // The dialog is open on `older`; `then` runs once it shows the comparison.
  async function openDialog() {
    getProfileVersions.mockResolvedValue(versions);
    detail();
    await start();
    await screen.findByText('Earlier versions');
    fireEvent.click(putButtons()[0]);
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByRole('region', { name: 'Basics' });
    return dialog;
  }
  const pressPut = (dialog: HTMLElement) => fireEvent.click(within(dialog).getByRole('button', { name: 'Put this version back' }));
  const elsewhere = () => fake.setSection('basics', { ...FULL.basics, summary: 'Changed in another tab.' });

  it('on 409 shows the sentence, loads the profile again, and then sends what the dialog now compares', async () => {
    const dialog = await openDialog();
    elsewhere();
    putBackVersion.mockImplementation(conflictOnPutBack(older));
    const loads = fake.loads;
    pressPut(dialog);
    await settle();
    await settle();
    expect(putBackVersion).toHaveBeenCalledTimes(1);
    expect(within(dialog).getByRole('alert')).toHaveTextContent(PUT_BACK_CONFLICT);
    expect(fake.loads).toBe(loads + 1);
    // The comparison is the true one now: it is the other tab's text that goes.
    expect(dialog.querySelector('del')).toHaveTextContent('Changed in another tab.');
    pressPut(dialog);
    await settle();
    expect(putBackVersion).toHaveBeenCalledTimes(2);
    expect((putBackVersion.mock.calls[1][1] as ProfileData).basics?.summary).toBe('Changed in another tab.');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(fake.data.basics?.summary).toBe(older.basics?.summary);
  });

  it('keeps the button off while the profile is loaded again, and when that fails says so', async () => {
    const dialog = await openDialog();
    elsewhere();
    putBackVersion.mockImplementation(conflictOnPutBack(older));
    fake.reloadHangs = true;
    pressPut(dialog);
    await settle();
    expect(within(dialog).getByText('Loading your profile again...')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Put this version back' })).toBeDisabled();
  });

  it('leaves the button off when the profile cannot be loaded again, and sends nothing', async () => {
    const dialog = await openDialog();
    elsewhere();
    putBackVersion.mockImplementation(conflictOnPutBack(older));
    fake.reloadFails = true;
    pressPut(dialog);
    await settle();
    await settle();
    expect(within(dialog).getByText(/Your profile could not be loaded just now/)).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Put this version back' })).toBeDisabled();
    expect(putBackVersion).toHaveBeenCalledTimes(1);
  });

  it('after an answer that was lost and a 404 (the version is gone), loads the profile again and says it was done', async () => {
    const dialog = await openDialog();
    fake.reloadFails = true; // the page cannot see that it was written
    putBackVersion.mockImplementation(async () => {
      fake.data = structuredClone(older);
      throw new Error('Network Error');
    });
    pressPut(dialog);
    await settle();
    await settle();
    expect(within(dialog).getByRole('alert')).toHaveTextContent('It is not known whether this was put back.');
    fake.reloadFails = false;
    putBackVersion.mockRejectedValue({ response: { status: 404, data: { detail: 'There is no such earlier version.' } } });
    pressPut(dialog);
    await settle();
    await settle();
    expect(within(dialog).getByText('That version is now your profile.')).toBeInTheDocument();
    expect(within(dialog).queryByText('There is no such earlier version.')).toBeNull();
  });

  it('after an answer that was lost and a 404, keeps the sentence when the profile is not that version', async () => {
    const dialog = await openDialog();
    putBackVersion.mockRejectedValueOnce(new Error('Network Error'));
    pressPut(dialog);
    await settle();
    putBackVersion.mockRejectedValue({ response: { status: 404, data: { detail: 'There is no such earlier version.' } } });
    const loads = fake.loads;
    pressPut(dialog);
    await settle();
    await settle();
    expect(fake.loads).toBeGreaterThan(loads);
    expect(within(dialog).getByRole('alert')).toHaveTextContent('There is no such earlier version.');
  });

  it('takes "changed as proposed" away when a version is put back, and "put back" away when a proposal is accepted', async () => {
    getProfileVersions.mockResolvedValue(versions);
    detail();
    await start();
    await screen.findByText('Earlier versions');
    ask();
    emit('proposal', proposal());
    acceptRefinement.mockImplementation(async () => {
      fake.data = { ...structuredClone(FULL), basics: { ...FULL.basics, summary: 'Designs dependable systems.' } };
      return getProfile();
    });
    click('Accept');
    await settle();
    expect(screen.getByText(/Your profile was changed as proposed/)).toBeInTheDocument();

    fireEvent.click(putButtons()[0]);
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByRole('region', { name: 'Basics' });
    putBackVersion.mockImplementation(async () => {
      fake.data = structuredClone(older);
      return getProfile();
    });
    pressPut(dialog);
    await settle();
    await settle();
    expect(screen.getByText(/That version was put back\./)).toBeInTheDocument();
    expect(screen.queryByText(/Your profile was changed as proposed/)).toBeNull();

    ask('Again');
    emit('proposal', proposal({ basics: { ...older.basics, summary: 'Designs again.' } }));
    acceptRefinement.mockImplementation(async () => {
      fake.data = { ...structuredClone(older), basics: { ...older.basics, summary: 'Designs again.' } };
      return getProfile();
    });
    click('Accept');
    await settle();
    expect(screen.getByText(/Your profile was changed as proposed/)).toBeInTheDocument();
    expect(screen.queryByText(/That version was put back\./)).toBeNull();
  });

  it('is off while a form is open, a synthesis runs or an Accept is on its way', async () => {
    getProfileVersions.mockResolvedValue(versions);
    await start();
    await screen.findByText('Earlier versions');
    expect(putButtons()[0]).toBeEnabled();
    click('Edit BSc at Fabrikam University');
    expect(putButtons()[0]).toBeDisabled();
    expect(screen.getByText(/Putting a version back is off while a form is open/)).toBeInTheDocument();

    getProfileVersions.mockResolvedValue(versions);
    await restart();
    await screen.findByText('Earlier versions');
    click(/Re-synthesize/);
    click('Replace my profile');
    expect(putButtons()[0]).toBeDisabled();
    expect(screen.getByText(/Putting a version back is off while a new profile is being made/)).toBeInTheDocument();

    getProfileVersions.mockResolvedValue(versions);
    await restart();
    await screen.findByText('Earlier versions');
    ask();
    emit('proposal', proposal());
    acceptRefinement.mockReturnValue(new Promise(() => {}));
    click('Accept');
    expect(putButtons()[0]).toBeDisabled();
    expect(screen.getByText(/Putting a version back is off while a proposal is being saved/)).toBeInTheDocument();
  });
});
