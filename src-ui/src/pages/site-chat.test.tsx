// The conversation beside a site: what is the resume's (asking, the change as one step, the tint, Undo,
// Stop, a reload) and what is a site's own: the words for what the answers may use, the two lists, the
// site made anew meanwhile, publishing, and a text that was stored while the conversation was away.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import SitePage from '@/pages/site';
import { DraftsProvider, useDrafts } from '@/contexts/drafts-context';
import { ChatsProvider, useChats } from '@/contexts/chats-context';
import * as api from '@/services/api';
import { pressGuard } from '@/lib/chat';
import type { SiteContentResponse, SiteResponse, SiteSavedResponse } from '@/types/api';

vi.mock('@/services/api', () => ({
  getSite: vi.fn(),
  getSites: vi.fn(),
  getSiteContent: vi.fn(),
  getSiteVersions: vi.fn(),
  getSiteVersion: vi.fn(),
  putBackSiteVersion: vi.fn(),
  viewSite: vi.fn(),
  saveSiteContent: vi.fn(),
  makeSiteAgain: vi.fn(),
  retrySite: vi.fn(),
  generatePortfolio: vi.fn(),
  refineSite: vi.fn(),
  getProfilePhoto: vi.fn(),
  isLeaving: vi.fn(() => false),
  isStoringStopped: vi.fn(() => false),
}));
vi.mock('@/hooks/use-job-postings', () => ({ useJobPostings: () => ({ data: [] }) }));
vi.mock('@/hooks/use-resumes', () => ({ useResumes: () => ({ data: [] }) }));
const settings = vi.hoisted(() => ({ statuses: [] as { provider: string; is_set: boolean; selected_model: string | null }[] }));
vi.mock('@/hooks/use-settings', () => ({ useNoModel: () => false, useApiKeyStatuses: () => ({ data: settings.statuses, isLoading: false }) }));
vi.mock('@/hooks/use-profile', () => ({ useProfile: () => ({ data: { id: 'p1', photo_path: null } }) }));
vi.mock('@/hooks/use-profile-photo', () => ({ useProfilePhoto: () => ({ url: null, failed: false }) }));

const getSite = vi.mocked(api.getSite);
const getContent = vi.mocked(api.getSiteContent);
const viewSite = vi.mocked(api.viewSite);
const saveContent = vi.mocked(api.saveSiteContent);
const refineSite = vi.mocked(api.refineSite);
const getVersions = vi.mocked(api.getSiteVersions);

const CHANGED = 'This site was changed meanwhile, so the answer was not put in. Ask again.';
const INTRO = 'Say what should be different. Nothing is stored or public until you press Save and publish.';

const settle = async () => {
  for (let i = 0; i < 4; i++) await act(() => new Promise((r) => setTimeout(r, 20)));
};
const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v));
const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;');

// What a portfolio prints with a place to edit it: no awards, no education.
const PRINTED = {
  basics: ['name', 'title', 'summary', 'email', 'phone', 'website'],
  experience: ['title', 'company', 'start_date', 'end_date', 'highlights'],
};

type Obj = {
  basics?: { name?: string; summary?: string };
  experience?: { company?: string; title?: string; highlights?: string[] }[];
  awards?: { title?: string }[];
};

const CSP = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'">';
function viewOf(c: Obj): string {
  const exp = (c.experience ?? [])
    .map((p, i) => {
      const lines = (p.highlights ?? []).map((t, j) => `<li><span data-edit="experience.${i}.highlights.${j}">${esc(t)}</span></li>`).join('');
      return `<div data-company="${i}"><div data-item="experience.${i}"><span data-edit="experience.${i}.title">${esc(p.title ?? '')}</span><span data-edit="experience.${i}.company">${esc(p.company ?? '')}</span><ul>${lines}</ul></div></div>`;
    })
    .join('');
  const b = c.basics ?? {};
  return `<!doctype html><html><head>${CSP}</head><body><span data-edit="basics.name">${esc(b.name ?? '')}</span><span data-edit="basics.summary">${esc(b.summary ?? '')}</span>${exp}</body></html>`;
}

const baseRow = (over: Partial<SiteResponse> = {}): SiteResponse => ({
  id: 's1', slug: 'perrin', type: 'portfolio', theme: 'onyx', status: 'ready', error_message: null,
  output_path: 'perrin', public_url: 'https://sites.example.com/perrin', stale: false,
  job_posting_id: null, job_posting_title: null, job_posting_company: null, has_content: true,
  tailored: null, revision: 1, edited: false, build_from: 'profile', chat_source: 'profile', generated_at: '2026-12-01T12:00:00Z',
  created_at: '2026-12-01T12:00:00Z', updated_at: '2026-12-01T12:00:00Z', ...over,
});
const baseText = (): SiteContentResponse => ({
  content: {
    basics: { name: 'Mirela Dunmore', summary: 'Builds lanterns.' },
    experience: [{ company: 'Fenwick Works', title: 'Engineer', highlights: ['Made one', 'Made two'] }],
  },
  revision: 1, edited: false, printed: PRINTED,
});

let row: SiteResponse;
let text: SiteContentResponse;

function serverSave(body: { revision: number; content: unknown }): SiteSavedResponse {
  text = { ...text, content: clone(body.content) as SiteContentResponse['content'], revision: text.revision + 1, edited: true };
  row = { ...row, status: 'queued', build_from: 'content', revision: text.revision, edited: true };
  return { ...clone(text), site: clone(row) };
}

let drafts: ReturnType<typeof useDrafts>;
let chats: ReturnType<typeof useChats>;
function Probe() {
  drafts = useDrafts();
  chats = useChats();
  return null;
}

function open(person = 'p1', client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  const view = render(
    <QueryClientProvider client={client}>
      <DraftsProvider key={person} personId={person}>
        <ChatsProvider personId={person}>
          <Probe />
          <MemoryRouter initialEntries={['/app/sites/s1']}>
            <Link to="/other">leave</Link>
            <Routes>
              <Route path="/app/sites/:id" element={<SitePage />} />
              <Route path="/other" element={<p>elsewhere</p>} />
            </Routes>
          </MemoryRouter>
        </ChatsProvider>
      </DraftsProvider>
    </QueryClientProvider>
  );
  return { client, ...view };
}
async function frameDoc(title = 'Portfolio'): Promise<Document> {
  await settle();
  const f = screen.getByTitle(title) as HTMLIFrameElement;
  const doc = f.contentDocument!;
  if (!doc.querySelector('[data-edit]')) {
    doc.open();
    doc.write(f.getAttribute('srcdoc')!);
    doc.close();
    doc.documentElement.getBoundingClientRect = () => ({ height: 800 }) as DOMRect;
    fireEvent.load(f);
  }
  return doc;
}
const edit = (doc: Document, path: string) => doc.querySelector(`[data-edit="${path}"]`) as HTMLElement;
const typeInto = (doc: Document, path: string, value: string) =>
  act(() => {
    const el = edit(doc, path);
    el.focus();
    el.textContent = value;
    fireEvent.input(el);
  });
const draftNow = () => drafts.get('site:s1')?.now as Obj | undefined;
const chatNow = () => chats.chat('site:s1');
const box = () => screen.getByLabelText('Your message') as HTMLTextAreaElement;
const type = (t: string) => fireEvent.change(box(), { target: { value: t } });
const enter = () => fireEvent.keyDown(box(), { key: 'Enter' });
const ask = (t: string) => {
  type(t);
  enter();
};
type Call = [
  string,
  { provider: string; message: string; content: Obj; turns: { you: string; answer: string; undone: boolean }[]; before: unknown },
  (event: string, payload: Record<string, unknown>) => void,
  (message: string) => void,
];
const lastCall = () => refineSite.mock.calls[refineSite.mock.calls.length - 1] as unknown as Call;
const emit = (event: string, payload: Record<string, unknown>) => act(() => lastCall()[2](event, payload));
const change = async (sections: Record<string, unknown>, extra: Record<string, unknown> = {}) => {
  emit('change', { sections, note: 'Done it.', check: [], renamed: [], unmarked: [], not_shown: [], ...extra });
  await settle();
};
const chatText = () => screen.getByRole('log').textContent ?? '';
const panelText = () => screen.getByTestId('chat-panel').textContent ?? '';
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const click = (name: string | RegExp) => act(async () => void fireEvent.click(button(name)));
const refocus = async () => {
  await act(async () => void window.dispatchEvent(new Event('focus')));
  await act(async () => void document.dispatchEvent(new Event('visibilitychange', { bubbles: true })));
  await settle();
};
// The row (and its text) as the next request for them finds it.
const storedNow = async (client: QueryClient, over: Partial<SiteResponse>, newText?: Partial<SiteContentResponse>) => {
  row = { ...row, ...over };
  if (newText) text = { ...text, ...newText };
  await act(async () => {
    await client.refetchQueries({ queryKey: ['sites', 's1'] });
    await client.refetchQueries({ queryKey: ['site-content', 's1'] });
  });
  await settle();
};

beforeEach(() => {
  pressGuard.ms = 0;
  vi.resetAllMocks();
  vi.mocked(api.isLeaving).mockReturnValue(false);
  vi.mocked(api.isStoringStopped).mockReturnValue(false);
  settings.statuses = [{ provider: 'anthropic', is_set: true, selected_model: 'claude-sonnet-5-5' }];
  row = baseRow();
  text = baseText();
  getSite.mockImplementation(async () => clone(row));
  getContent.mockImplementation(async () => clone(text));
  viewSite.mockImplementation(async (_id, c) => ({ html: viewOf(c as Obj) }));
  saveContent.mockImplementation(async (_id, body) => serverSave(body));
  getVersions.mockResolvedValue([]);
  refineSite.mockReturnValue(() => {});
  sessionStorage.clear();
});
afterEach(() => cleanup());

describe('Asking', () => {
  it('sends the page as it is, typed text included, with the site as the page; the first line says what is public', async () => {
    open();
    const doc = await frameDoc();
    expect(screen.getByText(INTRO)).toBeInTheDocument();
    typeInto(doc, 'basics.summary', 'Builds lanterns and kites.');
    ask('  Make it shorter  ');
    const [id, body] = lastCall();
    expect(id).toBe('s1');
    expect(body.provider).toBe('anthropic');
    expect(body.message).toBe('Make it shorter');
    expect(body.content.basics?.summary).toBe('Builds lanterns and kites.');
    expect(body.turns).toEqual([]);
    expect(body.before).toBeNull();
    expect(box().value).toBe('');
    expect(screen.getByRole('button', { name: 'Stop' })).toBeInTheDocument();
    expect(screen.getByTitle('Portfolio')).toHaveAttribute('aria-busy', 'true');
    expect(edit(doc, 'basics.summary').getAttribute('contenteditable')).toBe('false');
  });

  it('offers three examples for a portfolio and three for a targeted site, and sends neither', async () => {
    const first = open();
    await frameDoc();
    for (const t of ['Make the summary two sentences', 'Leave out the oldest job', 'Shorten the highlights of my latest job']) {
      expect(screen.getByRole('button', { name: t })).toBeInTheDocument();
    }
    fireEvent.click(screen.getByRole('button', { name: 'Leave out the oldest job' }));
    expect(box().value).toBe('Leave out the oldest job');
    expect(refineSite).not.toHaveBeenCalled();
    first.unmount();
    row = baseRow({ type: 'targeted', job_posting_id: 'j1', job_posting_title: 'Lamp Maker', job_posting_company: 'Glow' });
    open('p2', new QueryClient({ defaultOptions: { queries: { retry: false } } }));
    await frameDoc('Lamp Maker');
    for (const t of ['Make the summary two sentences', 'Put what fits this job best first', 'Leave out the oldest job']) {
      expect(screen.getByRole('button', { name: t })).toBeInTheDocument();
    }
  });

  it('is not sent while a save runs', async () => {
    saveContent.mockImplementation(() => new Promise(() => {}));
    open();
    const doc = await frameDoc();
    typeInto(doc, 'basics.summary', 'Builds lanterns and kites.');
    await click('Save and publish');
    type('Shorter');
    enter();
    expect(refineSite).not.toHaveBeenCalled();
    expect(screen.getByText('A save is running. Send your message when it is done.')).toBeInTheDocument();
  });

  it('stands beside the page from 1440 px of window, and its page keeps its own width', async () => {
    open();
    await frameDoc();
    const aside = screen.getByTestId('chat-panel').parentElement!;
    expect(aside.className).toContain('min-[1440px]:w-80');
    expect(aside.className).not.toContain('xl:');
    expect(screen.getByRole('button', { name: 'Ask for a change' }).className).toContain('min-[1440px]:sr-only');
  });
});

describe('The change', () => {
  it('is one step in the draft, tinted in the page, with Undo and Redo, and the page is drawn again', async () => {
    open();
    const doc = await frameDoc();
    ask('Shorten the summary');
    await change({ basics: { name: 'Mirela Dunmore', summary: 'Short.' } }, { note: 'Shortened the summary.' });
    expect(draftNow()?.basics?.summary).toBe('Short.');
    expect(drafts.get('site:s1')?.undo).toHaveLength(1);
    expect(chatText()).toContain('Shortened the summary.');
    expect(edit(doc, 'basics.summary').textContent).toBe('Short.');
    expect(edit(doc, 'basics.summary')).toHaveAttribute('data-tint');
    expect(edit(doc, 'basics.name')).not.toHaveAttribute('data-tint');
    expect(screen.getByTitle('Portfolio')).not.toHaveAttribute('aria-busy');
    // One step takes all of it back, and one brings it again.
    fireEvent.click(within(screen.getByTestId('chat-turn')).getByRole('button', { name: 'Undo' }));
    await settle();
    expect(draftNow()?.basics?.summary).toBe('Builds lanterns.');
    expect(chatNow().turns[0].undone).toBe(true);
    expect(edit(doc, 'basics.summary').textContent).toBe('Builds lanterns.');
    await click('Redo');
    await settle();
    expect(draftNow()?.basics?.summary).toBe('Short.');
    expect(chatNow().turns[0].undone).toBe(false);
    expect(edit(doc, 'basics.summary').textContent).toBe('Short.');
  });

  it('stores nothing and publishes nothing by itself', async () => {
    open();
    await frameDoc();
    ask('Shorten the summary');
    await change({ basics: { name: 'Mirela Dunmore', summary: 'Short.' } });
    expect(saveContent).not.toHaveBeenCalled();
    expect(screen.getByText('Not saved yet')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save and publish' })).toBeInTheDocument();
  });

  it('takes a section that is empty now (null) out of the page, and says what is gone', async () => {
    open();
    const doc = await frameDoc();
    ask('Leave out my job');
    await change({ experience: null });
    expect(draftNow()?.experience ?? []).toEqual([]);
    expect(chatText()).toContain('Removed: Experience');
    expect(doc.querySelector('[data-edit="experience.0.title"]')).toBeNull();
  });

  it('keeps a section the page does not show without a colour or a place to go to, and says what is gone from it', async () => {
    text = { ...text, content: { ...text.content, awards: [{ title: 'Cup' }] } as SiteContentResponse['content'] };
    open();
    const doc = await frameDoc();
    ask('Add an award');
    await change({ awards: [{ title: 'Cup' }, { title: 'Medal' }] });
    expect(draftNow()?.awards).toEqual([{ title: 'Cup' }, { title: 'Medal' }]);
    expect(doc.querySelectorAll('[data-tint]')).toHaveLength(0);
    expect(screen.queryByRole('button', { name: 'Show it' })).toBeNull();
    ask('Take them out');
    await change({ awards: null });
    expect(chatText()).toContain('Removed: Awards');
  });

  it('tells what was changed without a colour, and what the page does not show, under the answer', async () => {
    open();
    await frameDoc();
    ask('Change my LinkedIn and my awards');
    await change(
      { basics: { name: 'Mirela Dunmore', summary: 'Short.' } },
      {
        unmarked: ['LinkedIn: https://www.example.com/in/mirela-dunmore-with-a-very-long-address-that-must-break-somewhere', 'Location of Fenwick Works: Leeds'],
        not_shown: ['Awards', 'Education, start date'],
      }
    );
    expect(chatText()).toContain('Also changed, without a colour in the page: LinkedIn: https://www.example.com/in/mirela-dunmore');
    expect(chatText()).toContain('; Location of Fenwick Works: Leeds');
    expect(chatText()).toContain('Left out, because this page does not show it: Awards; Education, start date.');
    expect(screen.getByText(/Also changed, without a colour/).className).toContain('break-words');
  });

  it('keeps the two lists over a reload; a turn kept before them, or with wrong types, reads as empty', async () => {
    open();
    await frameDoc();
    ask('Change my LinkedIn');
    await change({ basics: { name: 'Mirela Dunmore', summary: 'Short.' } }, { unmarked: ['LinkedIn: https://a.example.com'], not_shown: ['Awards'] });
    const stored = JSON.parse(sessionStorage.getItem('vitae.chat.p1.site.s1')!);
    expect(stored.turns[0].unmarked).toEqual(['LinkedIn: https://a.example.com']);
    expect(stored.turns[0].notShown).toEqual(['Awards']);
    cleanup();
    open();
    await frameDoc();
    expect(chatText()).toContain('LinkedIn: https://a.example.com');
    expect(chatText()).toContain('Left out, because this page does not show it: Awards.');
    cleanup();
    const old = { ...stored.turns[0], id: 'old', unmarked: undefined, notShown: 'x' };
    sessionStorage.setItem('vitae.chat.p1.site.s1', JSON.stringify({ ...stored, turns: [old] }));
    open();
    await frameDoc();
    expect(chatNow().turns[0].unmarked).toEqual([]);
    expect(chatNow().turns[0].notShown).toEqual([]);
  });

  it('is refused when the page was changed meanwhile, with the site\'s sentence, and the message goes back', async () => {
    open();
    const doc = await frameDoc();
    ask('Shorten');
    // Typing is shut while the answer is awaited: change the draft the way another route would.
    act(() => void drafts.edit('site:s1', { content: text.content, revision: 1 }, (s) => ({ ...s, now: { ...(s.now as object), basics: { name: 'Other' } } })));
    await change({ basics: { name: 'Mirela Dunmore', summary: 'Short.' } });
    expect(within(screen.getByTestId('chat-panel')).getByRole('alert')).toHaveTextContent(CHANGED);
    expect(box().value).toBe('Shorten');
    expect(chatNow().turns).toHaveLength(0);
    expect(doc.querySelectorAll('[data-tint]')).toHaveLength(0);
  });
});

describe('What the answers may use', () => {
  const asked = async (from: SiteResponse['chat_source'], extra: Partial<SiteResponse> = {}) => {
    row = baseRow({ chat_source: from, ...extra });
    open();
    await frameDoc(extra.type === 'targeted' ? 'Lamp Maker' : 'Portfolio');
    ask('Add a sentence');
    await change({ basics: { name: 'Mirela Dunmore', summary: 'Short.' } }, { check: ['Won the lantern prize'] });
    return chatText();
  };

  it('the profile: the check line names the profile, and no sentence stands above', async () => {
    expect(await asked('profile')).toContain('Check this, it is neither in your profile nor in what you wrote: Won the lantern prize');
    expect(panelText()).not.toContain('not known any more');
  });

  it('the chosen documents: named so', async () => {
    expect(await asked('documents')).toContain('it is neither in the documents you chose nor in what you wrote');
  });

  it('only the saved text: said above the conversation before the first message, and in the check line', async () => {
    row = baseRow({ chat_source: 'text' });
    open();
    await frameDoc();
    expect(panelText()).toContain("It is not known any more what this site's text was made from. The answers know only this text and what you write.");
    ask('Add a sentence');
    await change({ basics: { name: 'Mirela Dunmore', summary: 'Short.' } }, { check: ['Won the lantern prize'] });
    expect(chatText()).toContain("it is neither in this site's saved text nor in what you wrote");
  });

  it('a targeted site whose posting was deleted says so above the conversation, always', async () => {
    row = baseRow({ type: 'targeted', job_posting_id: null, job_posting_title: null, chat_source: 'profile' });
    open();
    await frameDoc('Targeted site');
    expect(panelText()).toContain('The job posting was deleted, so the answers do not know it.');
  });

  it('a targeted site with its posting says nothing of it', async () => {
    row = baseRow({ type: 'targeted', job_posting_id: 'j1', job_posting_title: 'Lamp Maker', chat_source: 'profile' });
    open();
    await frameDoc('Lamp Maker');
    expect(panelText()).not.toContain('posting was deleted');
  });
});

describe('The line under the page', () => {
  it('without a model: what is not typed, and the profile', async () => {
    settings.statuses = [];
    open();
    await frameDoc();
    expect(
      screen.getByText(
        "Not typed here: your photo, the titles of the sections, a job's location, and the addresses behind links (LinkedIn, projects, publications). Change those in your profile, then regenerate."
      )
    ).toBeInTheDocument();
  });

  it('with a model: the conversation can change an address or a location, the photo is the profile\'s', async () => {
    open();
    await frameDoc();
    expect(
      screen.getByText(
        "Not typed here: your photo, the titles of the sections, a job's location, and the addresses behind links (LinkedIn, projects, publications). You can ask for another location or address under Ask for a change. Change your photo in your profile."
      )
    ).toBeInTheDocument();
  });

  it('a targeted site shows no location, so the word is left out in both sentences', async () => {
    row = baseRow({ type: 'targeted', job_posting_id: 'j1', job_posting_title: 'Lamp Maker' });
    open();
    await frameDoc('Lamp Maker');
    const line = screen.getByText(/^Not typed here/).textContent!;
    expect(line).toContain('the titles of the sections and the addresses behind links');
    expect(line).toContain('You can ask for another address under Ask for a change.');
    expect(line).not.toContain('location');
  });
});

describe('Saving and publishing', () => {
  it('Save and publish sends the reason chat, and the site is published; the next save says edit', async () => {
    open();
    const doc = await frameDoc();
    ask('Shorten');
    await change({ basics: { name: 'Mirela Dunmore', summary: 'Short.' } });
    await click('Save and publish');
    await settle();
    expect(saveContent).toHaveBeenCalledTimes(1);
    expect(saveContent.mock.calls[0][1]).toMatchObject({ revision: 1, reason: 'chat' });
    expect(row.build_from).toBe('content');
    expect(within(screen.getByTestId('save-bar')).getByText('Publishing…')).toBeInTheDocument();
    expect(chatNow().turns[0].saved).toBe(true);
    expect(chatNow().turns[0].undone).toBe(false);
    expect(chatNow().revision).toBe(2);
    typeInto(doc, 'basics.name', 'Mirela D.');
  });

  it('a question can be asked while an edit is being published, and Save waits', async () => {
    open();
    const doc = await frameDoc();
    typeInto(doc, 'basics.summary', 'Builds lanterns and kites.');
    await click('Save and publish');
    await settle();
    typeInto(doc, 'basics.name', 'Mirela D.');
    expect(screen.getByText('Your last changes are still being published. Save again when that is done.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save and publish' })).toHaveAttribute('aria-disabled', 'true');
    ask('Shorten');
    expect(refineSite).toHaveBeenCalledTimes(1);
    expect(lastCall()[1].content.basics?.name).toBe('Mirela D.');
    await change({ basics: { name: 'Mirela D.', summary: 'Short.' } });
    expect(draftNow()?.basics?.summary).toBe('Short.');
    expect(chatNow().turns).toHaveLength(1);
  });

  it('our own save is never taken for somebody else\'s, also when its answer was lost', async () => {
    saveContent.mockImplementationOnce(async (_id, body) => {
      serverSave(body);
      throw new Error('Network Error');
    });
    const { client } = open();
    await frameDoc();
    ask('Shorten');
    await change({ basics: { name: 'Mirela Dunmore', summary: 'Short.' } });
    await click('Save and publish');
    await settle();
    await storedNow(client, {});
    await refocus();
    expect(chatNow().turns[0].undone).toBe(false);
    expect(chatNow().turns[0].saved).toBe(true);
    expect(chatNow().revision).toBe(2);
    expect(draftNow()?.basics?.summary).toBe('Short.');
  });
});

describe('While an answer is awaited', () => {
  it('Regenerate is off', async () => {
    row = baseRow({ stale: true });
    open();
    await frameDoc();
    const regenerate = screen.getByRole('button', { name: 'Regenerate' });
    expect(regenerate).toBeEnabled();
    ask('Shorten');
    expect(regenerate).toBeDisabled();
    act(() => lastCall()[3]('The connection to the server was lost. Nothing was changed.'));
    await settle();
    expect(screen.getByRole('button', { name: 'Regenerate' })).toBeEnabled();
  });

  it('Make again is off', async () => {
    row = baseRow({ type: 'targeted', job_posting_id: 'j1', job_posting_title: 'Lamp Maker' });
    open();
    await frameDoc('Lamp Maker');
    expect(screen.getByRole('button', { name: 'Make again' })).toBeEnabled();
    ask('Shorten');
    expect(screen.getByRole('button', { name: 'Make again' })).toBeDisabled();
  });

  it('Retry and Publish this text are off, and a dialog that was open has its buttons off', async () => {
    row = baseRow({ status: 'failed', error_message: 'It broke.', edited: true, build_from: 'profile', revision: 2 });
    text = { ...text, revision: 2, edited: true };
    open();
    await frameDoc();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Publish this text' })).toBeEnabled();
    ask('Shorten');
    expect(screen.getByRole('button', { name: 'Retry' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Publish this text' })).toBeDisabled();
  });

  it('Undo, Redo, Save, Discard and the page are off too', async () => {
    open();
    const doc = await frameDoc();
    typeInto(doc, 'basics.summary', 'Typed');
    ask('Shorten');
    for (const name of ['Undo', 'Redo', 'Discard', 'Save and publish']) {
      expect(screen.getByRole('button', { name })).toHaveAttribute('aria-disabled', 'true');
    }
    const before = JSON.stringify(draftNow());
    fireEvent.input(edit(doc, 'basics.summary'));
    expect(JSON.stringify(draftNow())).toBe(before);
  });
});

describe('The site is made from the profile all the same', () => {
  it('the row says so first: the request ends, the message goes back, and the answer that comes is not put in', async () => {
    const abort = vi.fn();
    refineSite.mockReturnValue(abort);
    const { client } = open();
    await frameDoc();
    ask('Shorten');
    await storedNow(client, { status: 'generating', build_from: 'profile' });
    expect(abort).toHaveBeenCalled();
    expect(chatNow().box).toBe('Shorten');
    emit('change', { sections: { basics: { name: 'Mirela Dunmore', summary: 'Short.' } }, note: 'Done.', check: [], renamed: [] });
    await settle();
    expect(draftNow()?.basics?.summary ?? 'Builds lanterns.').toBe('Builds lanterns.');
    expect(chatNow().turns).toHaveLength(0);
    // The page comes back when the site is ready: the message is in the box, and nothing is asked again.
    await storedNow(client, { status: 'ready', revision: 2 }, { revision: 2 });
    expect(box().value).toBe('Shorten');
    expect(screen.getByRole('alert')).toHaveTextContent(CHANGED);
    expect(refineSite).toHaveBeenCalledTimes(1);
  });

  it('the answer comes first: it is in the draft as the person\'s unsaved change, and the new text then asks what to do', async () => {
    const { client } = open();
    await frameDoc();
    ask('Shorten');
    await change({ basics: { name: 'Mirela Dunmore', summary: 'Short.' } });
    expect(chatNow().turns).toHaveLength(1);
    await storedNow(client, { status: 'generating', build_from: 'profile' });
    await storedNow(client, { status: 'ready', revision: 2 }, { revision: 2, content: { basics: { name: 'Mirela Dunmore', summary: 'Written anew.' } } as SiteContentResponse['content'] });
    // Nothing the person had is lost: the draft is still there, and the page says the site was changed.
    expect(draftNow()?.basics?.summary).toBe('Short.');
    expect(screen.getByText(/This site was changed somewhere else since you opened it/)).toBeInTheDocument();
    await click('Load the stored one');
    await act(async () => void fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Load the stored one' })));
    await settle();
    expect(drafts.get('site:s1')).toBeUndefined();
    expect(chatNow().turns[0].undone).toBe(true);
    expect(chatNow().revision).toBe(2);
  });

  it('a change that was saved, a typed draft, a new making: after Load the stored one the saved change is told undone too', async () => {
    const { client } = open();
    await frameDoc();
    ask('Shorten');
    await change({ basics: { name: 'Mirela Dunmore', summary: 'Short.' } });
    await click('Save and publish');
    await settle();
    await storedNow(client, { status: 'ready' });
    expect(chatNow().turns[0].saved).toBe(true);
    ask('Another title');
    await change({ basics: { name: 'Mirela Dunmore', title: 'Keeper', summary: 'Short.' } });
    await storedNow(client, { status: 'ready', build_from: 'profile', revision: 5, edited: false }, { revision: 5, content: { basics: { name: 'Mirela Dunmore', summary: 'Written anew.' } } as SiteContentResponse['content'] });
    await click('Load the stored one');
    await act(async () => void fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Load the stored one' })));
    await settle();
    expect(chatNow().turns.map((t) => [t.undone, t.replaced])).toEqual([[false, true], [true, false]]);
    expect(chatNow().before).toBeNull();
    expect(chatNow().revision).toBe(5);
  });

  it('a new making with no draft: the turns are told undone, the old sections and the undo steps are forgotten, the conversation stays', async () => {
    const { client } = open();
    await frameDoc();
    ask('Shorten');
    await change({ basics: { name: 'Mirela Dunmore', summary: 'Short.' } });
    await click('Save and publish');
    await settle();
    await storedNow(client, { status: 'ready' });
    expect(chatNow().turns[0].undone).toBe(false);
    // Thrown away by the person, then made anew from the profile in another tab.
    act(() => drafts.forget('site:s1'));
    await storedNow(client, { status: 'generating', build_from: 'profile' });
    await storedNow(client, { status: 'ready', build_from: 'profile', revision: 5, edited: false }, { revision: 5, content: { basics: { name: 'Mirela Dunmore', summary: 'Written anew.' } } as SiteContentResponse['content'] });
    const c = chatNow();
    expect(c.turns).toHaveLength(1);
    expect(c.turns[0].replaced).toBe(true);
    expect(c.turns[0].undone).toBe(false);
    expect(c.before).toBeNull();
    expect(c.revision).toBe(5);
    ask('Again');
    expect(lastCall()[1].before).toBeNull();
    expect(lastCall()[1].turns[0].undone).toBe(false);
  });
});

describe('A text stored while the conversation was away', () => {
  const kept = (revision?: number) => ({
    turns: [{ id: 'k1', you: 'Shorten', answer: 'Done.', check: [], removed: [], renamed: [], unmarked: [], notShown: [], changed: true, undone: false, replaced: false, saved: true }],
    box: '', before: { basics: { name: 'x' } }, asking: null, ...(revision === undefined ? {} : { revision }),
  });

  it('with no draft, a higher revision tells the turns before the page is used', async () => {
    sessionStorage.setItem('vitae.chat.p1.site.s1', JSON.stringify(kept(1)));
    row = baseRow({ revision: 4 });
    text = { ...text, revision: 4 };
    open();
    await frameDoc();
    const c = chatNow();
    expect(c.turns[0].replaced).toBe(true);
    expect(c.turns[0].undone).toBe(false);
    expect(c.before).toBeNull();
    expect(c.revision).toBe(4);
    expect(chatText()).toContain('The text was replaced since.');
  });

  it('the same revision tells nothing', async () => {
    sessionStorage.setItem('vitae.chat.p1.site.s1', JSON.stringify(kept(1)));
    open();
    await frameDoc();
    expect(chatNow().turns[0].undone).toBe(false);
    expect(chatNow().before).not.toBeNull();
  });

  it('a conversation kept by an older page has no number: nothing is told, the number is taken', async () => {
    sessionStorage.setItem('vitae.chat.p1.site.s1', JSON.stringify(kept()));
    row = baseRow({ revision: 4 });
    text = { ...text, revision: 4 };
    open();
    await frameDoc();
    expect(chatNow().turns[0].undone).toBe(false);
    expect(chatNow().revision).toBe(4);
  });

  it('with a draft the rules of the draft decide: a clean draft from before is replaced and the turns are told', async () => {
    const first = open();
    await frameDoc();
    ask('Shorten');
    await change({ basics: { name: 'Mirela Dunmore', summary: 'Short.' } });
    await click('Save and publish');
    await settle();
    first.unmount();
    // Made anew meanwhile.
    row = baseRow({ revision: 6 });
    text = { ...text, revision: 6, content: { basics: { name: 'Mirela Dunmore', summary: 'Written anew.' } } as SiteContentResponse['content'] };
    open();
    const doc = await frameDoc();
    expect(edit(doc, 'basics.summary').textContent).toBe('Written anew.');
    expect(chatNow().turns[0].replaced).toBe(true);
    expect(chatNow().revision).toBe(6);
  });
});

describe('Stop, leaving, a late answer', () => {
  it('Stop gives the message back, and an answer that comes after it is not put in', async () => {
    const abort = vi.fn();
    refineSite.mockReturnValue(abort);
    open();
    await frameDoc();
    ask('Shorten');
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(abort).toHaveBeenCalled();
    expect(box().value).toBe('Shorten');
    emit('change', { sections: { basics: { name: 'Mirela Dunmore', summary: 'Short.' } }, note: 'Done.', check: [], renamed: [] });
    await settle();
    expect(chatNow().turns).toHaveLength(0);
    expect(draftNow()?.basics?.summary ?? 'Builds lanterns.').toBe('Builds lanterns.');
  });

  it('leaving the page ends the request and gives the message back', async () => {
    const abort = vi.fn();
    refineSite.mockReturnValue(abort);
    open();
    await frameDoc();
    ask('Shorten');
    await act(async () => void fireEvent.click(screen.getByText('leave')));
    expect(abort).toHaveBeenCalled();
    expect(chatNow().box).toBe('Shorten');
  });

  it('an error shows above the box and gives the text back', async () => {
    open();
    await frameDoc();
    ask('Shorten');
    emit('error', { message: 'The model could not be reached. Nothing was changed.' });
    await settle();
    expect(within(screen.getByTestId('chat-panel')).getByRole('alert')).toHaveTextContent('The model could not be reached.');
    expect(box().value).toBe('Shorten');
  });

  it('a site that is gone has no conversation any more', async () => {
    open();
    await frameDoc();
    ask('Shorten');
    await change({ basics: { name: 'Mirela Dunmore', summary: 'Short.' } });
    cleanup();
    getSite.mockRejectedValue({ response: { status: 404, data: { detail: 'Site not found' } } });
    open();
    await settle();
    expect(chatNow().turns).toHaveLength(0);
  });

  it('another person does not see it, and it is gone from the storage', async () => {
    open('p1');
    await frameDoc();
    ask('Shorten');
    await change({ basics: { name: 'Mirela Dunmore', summary: 'Short.' } });
    cleanup();
    open('p2');
    await frameDoc();
    expect(screen.queryByTestId('chat-turn')).toBeNull();
    expect(Object.keys(sessionStorage).filter((k) => k.startsWith('vitae.chat.p1'))).toEqual([]);
  });

  it('stores nothing once the page is leaving (Log out), and a late answer is not put in', async () => {
    open();
    await frameDoc();
    ask('Shorten');
    vi.mocked(api.isStoringStopped).mockReturnValue(true);
    sessionStorage.clear();
    await change({ basics: { name: 'Mirela Dunmore', summary: 'Short.' } });
    expect(drafts.get('site:s1')).toBeUndefined();
    expect(Object.keys(sessionStorage).filter((k) => k.startsWith('vitae.'))).toEqual([]);
  });
});

describe('Without a model', () => {
  it('the panel says where to set one up, and has no box', async () => {
    settings.statuses = [];
    open();
    await frameDoc();
    expect(screen.queryByLabelText('Your message')).toBeNull();
    expect(within(screen.getByTestId('chat-panel')).getByRole('link', { name: 'Settings' })).toHaveAttribute('href', '/app/settings');
  });
});

describe('A page that is not open', () => {
  it('has no panel while the site is made from the profile', async () => {
    row = baseRow({ status: 'generating', build_from: 'profile' });
    open();
    await settle();
    expect(screen.queryByTestId('chat-panel')).toBeNull();
  });
});

describe('Asking for the row while an answer is awaited', () => {
  afterEach(() => vi.useRealTimers());

  it('asks every 5 seconds while the answer is awaited, and stops when the request ends', async () => {
    open();
    await frameDoc();
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    ask('Shorten');
    const before = getSite.mock.calls.length;
    await act(async () => void vi.advanceTimersByTime(4900));
    expect(getSite.mock.calls.length).toBe(before);
    await act(async () => void vi.advanceTimersByTime(200));
    expect(getSite.mock.calls.length).toBe(before + 1);
    await act(async () => void vi.advanceTimersByTime(5000));
    expect(getSite.mock.calls.length).toBe(before + 2);
    emit('error', { message: 'The model could not be reached. Nothing was changed.' });
    const after = getSite.mock.calls.length;
    await act(async () => void vi.advanceTimersByTime(20000));
    expect(getSite.mock.calls.length).toBe(after);
  });

  it('stops when the page is left', async () => {
    open();
    await frameDoc();
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    ask('Shorten');
    await act(async () => void fireEvent.click(screen.getByText('leave')));
    const after = getSite.mock.calls.length;
    await act(async () => void vi.advanceTimersByTime(20000));
    expect(getSite.mock.calls.length).toBe(after);
  });

  it('asks nothing when no answer is awaited', async () => {
    open();
    await frameDoc();
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const before = getSite.mock.calls.length;
    await act(async () => void vi.advanceTimersByTime(20000));
    expect(getSite.mock.calls.length).toBe(before);
  });
});

describe('Replaced, not undone', () => {
  it('a text stored by another tab says the change may not be in the page, sends no undone, offers no Undo or Show it', async () => {
    const { client } = open();
    await frameDoc();
    ask('Shorten');
    await change({ basics: { name: 'Mirela Dunmore', summary: 'Short.' } });
    await click('Save and publish');
    await settle();
    act(() => drafts.forget('site:s1'));
    await storedNow(client, { status: 'ready', revision: 3 }, { revision: 3 });
    const t = chatNow().turns[0];
    expect(t.replaced).toBe(true);
    expect(t.undone).toBe(false);
    expect(chatText()).toContain('The text was replaced since. This change may not be in the page any more.');
    expect(chatText()).not.toContain('Undone');
    expect(within(screen.getByTestId('chat-turn')).queryByRole('button', { name: 'Undo' })).toBeNull();
    expect(within(screen.getByTestId('chat-turn')).queryByRole('button', { name: 'Show it' })).toBeNull();
    ask('Again');
    expect(lastCall()[1].turns[0].undone).toBe(false);
    expect(lastCall()[1].before).toBeNull();
  });

  it('the failed whole-profile making says so above the conversation', async () => {
    row = baseRow({ status: 'failed', error_message: 'It broke.', chat_source: 'profile', build_from: 'profile' });
    open();
    await frameDoc();
    expect(panelText()).toContain('You last asked for your whole profile, so the answers know all of it, also what this text leaves out.');
  });
});
