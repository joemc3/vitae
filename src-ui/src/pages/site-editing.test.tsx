import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import SitePage from '@/pages/site';
import SitesPage from '@/pages/sites';
import { DraftsProvider, useDrafts } from '@/contexts/drafts-context';
import { ChatsProvider } from '@/contexts/chats-context';
import { clearStoredDrafts } from '@/lib/draft-storage';
import { sameContent } from '@/components/page-editor/draft';
import { SITE_SHAPE_ALL } from '@/components/page-editor/site-shape';
import * as api from '@/services/api';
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
  getProfilePhoto: vi.fn(),
  isLeaving: vi.fn(() => false),
  isStoringStopped: vi.fn(() => false),
}));
vi.mock('@/hooks/use-job-postings', () => ({ useJobPostings: () => ({ data: [] }) }));
vi.mock('@/hooks/use-resumes', () => ({ useResumes: () => ({ data: [] }) }));
vi.mock('@/components/ThemeGallery', () => ({ ThemeGallery: () => null }));
vi.mock('@/components/PreviewModal', () => ({ PreviewModal: () => null }));
vi.mock('@/hooks/use-settings', () => ({ useNoModel: () => false, useApiKeyStatuses: () => ({ data: [] }) }));
vi.mock('@/hooks/use-profile', () => ({ useProfile: () => ({ data: { id: 'p1', photo_path: null } }) }));
vi.mock('@/hooks/use-profile-photo', () => ({ useProfilePhoto: () => ({ url: null, failed: false }) }));

const getSite = vi.mocked(api.getSite);
const getSites = vi.mocked(api.getSites);
const getContent = vi.mocked(api.getSiteContent);
const viewSite = vi.mocked(api.viewSite);
const saveContent = vi.mocked(api.saveSiteContent);
const getVersions = vi.mocked(api.getSiteVersions);
const getVersion = vi.mocked(api.getSiteVersion);
const putBack = vi.mocked(api.putBackSiteVersion);
const retrySite = vi.mocked(api.retrySite);

const CONFLICT = 'This site was changed since you opened it. Nothing was saved.';
const PUBLISHING = 'Your last changes are still being published. Save again when that is done.';
const STILL = 'Your last changes are still being published. Put a version back when that is done.';

const settle = async () => {
  for (let i = 0; i < 4; i++) await act(() => new Promise((r) => setTimeout(r, 20)));
};
const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v));
const reply = (status: number, detail: unknown) => ({ response: { status, data: { detail } } });
const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;');

// What a portfolio prints with a place to edit it (src-api/app/services/site_printed.py).
const PRINTED = {
  basics: ['name', 'title', 'summary', 'email', 'phone', 'website'],
  skills: ['category', 'items'],
  experience: ['title', 'company', 'start_date', 'end_date', 'highlights'],
  projects: ['name', 'description', 'role', 'technologies', 'outcomes'],
  education: ['institution', 'degree', 'field', 'start_date', 'end_date', 'notes'],
};

type Obj = {
  basics?: { name?: string; summary?: string; website?: string; linkedin?: string };
  experience?: { company?: string; title?: string; location?: string; highlights?: string[] }[];
  projects?: { name?: string; url?: string }[];
  awards?: { title?: string }[];
};

const CSP = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'">';
// A view of a content, marked as the server's are.
function viewOf(c: Obj): string {
  const exp = (c.experience ?? [])
    .map((p, i) => {
      const lines = (p.highlights ?? []).map((t, j) => `<li><span data-edit="experience.${i}.highlights.${j}">${esc(t)}</span></li>`).join('');
      return `<div data-company="${i}"><div data-item="experience.${i}"><span data-edit="experience.${i}.title">${esc(p.title ?? '')}</span><span data-edit="experience.${i}.company">${esc(p.company ?? '')}</span><ul>${lines}</ul></div></div>`;
    })
    .join('');
  const projects = (c.projects ?? [])
    .map((p, i) => `<div data-item="projects.${i}"><span data-edit="projects.${i}.name">${esc(p.name ?? '')}</span></div>`)
    .join('');
  const b = c.basics ?? {};
  const site = b.website !== undefined ? `<span data-edit="basics.website">${esc(b.website)}</span>` : '';
  return `<!doctype html><html><head>${CSP}</head><body><span data-edit="basics.name">${esc(b.name ?? '')}</span><span data-edit="basics.summary">${esc(b.summary ?? '')}</span>${site}${exp}${projects}</body></html>`;
}

const baseRow = (over: Partial<SiteResponse> = {}): SiteResponse => ({
  id: 's1', slug: 'perrin', type: 'portfolio', theme: 'onyx', status: 'ready', error_message: null,
  output_path: 'perrin', public_url: 'https://sites.example.com/perrin', stale: false,
  job_posting_id: null, job_posting_title: null, job_posting_company: null, has_content: true,
  tailored: null, revision: 1, edited: false, build_from: 'profile', generated_at: '2026-12-01T12:00:00Z',
  created_at: '2026-12-01T12:00:00Z', updated_at: '2026-12-01T12:00:00Z', ...over,
});
const baseText = (): SiteContentResponse => ({
  content: {
    basics: { name: 'Perrin Larkhollow', summary: 'Builds lanterns.' },
    experience: [{ company: 'Fenwick Works', title: 'Engineer', highlights: ['Made one', 'Made two'] }],
  },
  revision: 1, edited: false, printed: PRINTED,
});

let row: SiteResponse;
let text: SiteContentResponse;

const publishingNow = () => (row.status === 'queued' || row.status === 'generating') && row.build_from === 'content';
const completed = (c: Obj): Obj => {
  const out = clone(c);
  const w = out.basics?.website;
  if (w && !/^[a-z][a-z0-9+.-]*:/i.test(w)) out.basics!.website = `https://${w}`;
  return out;
};
// The server's answer to a save, as the contract says.
function serverSave(body: { revision: number; content: unknown }): SiteSavedResponse {
  const same = sameContent(SITE_SHAPE_ALL, body.content, text.content);
  // An equal text on a failed site is published again, whatever revision is named.
  if (same && row.status === 'failed') row = { ...row, status: 'queued', build_from: 'content', error_message: null };
  if (!same && publishingNow()) throw reply(409, PUBLISHING);
  if (!same && body.revision !== text.revision) throw reply(409, CONFLICT);
  if (!same) {
    text = { ...text, content: completed(body.content as Obj), revision: text.revision + 1, edited: true };
    row = { ...row, status: 'queued', build_from: 'content', revision: text.revision, edited: true };
  }
  return { ...clone(text), site: clone(row) };
}

let drafts: ReturnType<typeof useDrafts>;
function Probe() {
  drafts = useDrafts();
  return null;
}

function Tree({ client, path, person = 'p1' }: { client: QueryClient; path: string; person?: string }) {
  return (
    <QueryClientProvider client={client}>
      <DraftsProvider personId={person}><ChatsProvider personId={person}>
        <Probe />
        <MemoryRouter initialEntries={[path]}>
          <Link to="/app/sites">to list</Link>
          <Link to="/app/sites/s1">to site</Link>
          <Routes>
            <Route path="/app/sites" element={<SitesPage />} />
            <Route path="/app/sites/:id" element={<SitePage />} />
          </Routes>
        </MemoryRouter>
      </ChatsProvider></DraftsProvider>
    </QueryClientProvider>
  );
}
const newClient = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });
function open(path = '/app/sites/s1', person = 'p1') {
  const client = newClient();
  const view = render(<Tree client={client} path={path} person={person} />);
  return { client, ...view };
}

// jsdom does not load srcdoc: write the document by hand, as the browser would have.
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
    el.textContent = value;
    fireEvent.input(el);
  });
const click = (name: string | RegExp) => act(async () => void fireEvent.click(screen.getByRole('button', { name })));
const bar = () => screen.queryByTestId('save-bar');
const draftNow = () => drafts.get('site:s1')?.now as Obj | undefined;
const caret = (doc: Document, el: HTMLElement) => {
  const r = doc.createRange();
  r.setStart(el.firstChild ?? el, el.firstChild ? (el.textContent ?? '').length : 0);
  r.collapse(true);
  const s = doc.getSelection()!;
  s.removeAllRanges();
  s.addRange(r);
};
const focusText = (doc: Document, path: string) => {
  const el = edit(doc, path);
  act(() => el.focus());
  caret(doc, el);
  return el;
};
const press = async (g: string, name: string) => {
  const group = within(screen.getByRole('toolbar')).getByRole('group', { name: g });
  await act(async () => void fireEvent.click(within(group).getByRole('button', { name })));
  await settle();
};
// The row as the next request for it would find it.
const rowIs = async (client: QueryClient, over: Partial<SiteResponse>) => {
  row = { ...row, ...over };
  await act(async () => void (await client.refetchQueries({ queryKey: ['sites', 's1'] })));
  await settle();
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(api.isLeaving).mockReturnValue(false);
  row = baseRow();
  text = baseText();
  getSite.mockImplementation(async () => clone(row));
  getSites.mockImplementation(async () => [clone(row)]);
  getContent.mockImplementation(async () => clone(text));
  viewSite.mockImplementation(async (_id, c) => ({ html: viewOf(c as Obj) }));
  saveContent.mockImplementation(async (_id, body) => serverSave(body));
  getVersions.mockResolvedValue([]);
  sessionStorage.clear();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('Typing, saving and publishing', () => {
  it('has the page, its strip and no bar until something changes', async () => {
    open();
    await frameDoc();
    expect(bar()).toBeNull();
    expect(screen.getByText('Click a text to change it.')).toBeInTheDocument();
    expect(screen.getByText('Changes here are on this site only. Your profile stays as it is.')).toBeInTheDocument();
    expect(screen.getByText(/Not typed here: your photo, the titles of the sections, a job's location, and the addresses behind links/)).toBeInTheDocument();
  });

  it('saves with the revision it began from, then says it is publishing and that visitors see the old page', async () => {
    open();
    const doc = await frameDoc();
    typeInto(doc, 'basics.summary', 'Builds lanterns and kites.');
    expect(within(bar()!).getByText('Not saved yet')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save and publish' })).toBeInTheDocument();
    await click('Save and publish');
    await settle();
    expect(saveContent).toHaveBeenCalledTimes(1);
    expect(saveContent).toHaveBeenCalledWith('s1', {
      revision: 1,
      content: { ...baseText().content, basics: { name: 'Perrin Larkhollow', summary: 'Builds lanterns and kites.' } },
      reason: 'edit',
    });
    expect(within(bar()!).getByText('Publishing…')).toBeInTheDocument();
    expect(within(bar()!).getByText('Visitors see the old page until it is done.')).toBeInTheDocument();
    expect(screen.queryByText('Not saved yet')).toBeNull();
    expect(drafts.hasUnsaved).toBe(false);
    expect(sessionStorage.length).toBe(0);
    // The page stays open, and nothing was asked for as another text.
    expect(screen.getByTitle('Portfolio')).toBeInTheDocument();
  });

  it('says Published. when the row is ready again, and not after only opening the page', async () => {
    const { client } = open();
    const doc = await frameDoc();
    expect(screen.queryByText('Published.')).toBeNull();
    typeInto(doc, 'basics.summary', 'New');
    await click('Save and publish');
    await settle();
    expect(screen.queryByText('Published.')).toBeNull();
    await rowIs(client, { status: 'ready' });
    expect(within(bar()!).getByText('Published.')).toBeInTheDocument();
    expect(screen.queryByText('Publishing…')).toBeNull();
  });

  it('a page opened while it is publishing says so, can be typed in, and Save waits for the end', async () => {
    text = { ...baseText(), revision: 2, edited: true };
    row = baseRow({ status: 'generating', build_from: 'content', revision: 2, edited: true });
    const { client } = open();
    const doc = await frameDoc();
    expect(within(bar()!).getByText('Publishing…')).toBeInTheDocument();
    // Nothing to save: no reason is given.
    expect(screen.queryByText(PUBLISHING)).toBeNull();
    typeInto(doc, 'basics.name', 'Perrin A.');
    expect(screen.getByText(PUBLISHING)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save and publish' })).toHaveAttribute('aria-disabled', 'true');
    await click('Save and publish');
    expect(saveContent).not.toHaveBeenCalled();
    expect(draftNow()).toMatchObject({ basics: { name: 'Perrin A.' } });
    // Done: Save works, with the revision of the text that was published.
    await rowIs(client, { status: 'ready' });
    expect(screen.queryByText(PUBLISHING)).toBeNull();
    await click('Save and publish');
    await settle();
    expect(saveContent).toHaveBeenCalledWith('s1', expect.objectContaining({ revision: 2 }));
  });

  it('shows another 409 as it is and keeps the draft, with no question of two ways', async () => {
    saveContent.mockRejectedValueOnce(reply(409, PUBLISHING));
    open();
    const doc = await frameDoc();
    typeInto(doc, 'basics.summary', 'Mine');
    await click('Save and publish');
    await settle();
    expect(screen.getByText(PUBLISHING)).toBeInTheDocument();
    expect(screen.queryByText(/changed somewhere else/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save mine instead' })).toBeNull();
    expect(draftNow()).toMatchObject({ basics: { summary: 'Mine' } });
    expect(drafts.get('site:s1')?.conflict).toBe(false);
    expect(screen.getByRole('button', { name: 'Save and publish' })).toBeEnabled();
  });

  it('shows the sentence of a site that is being made, and keeps the draft', async () => {
    saveContent.mockRejectedValueOnce(reply(409, 'This site is still being made. Try again when it is ready.'));
    open();
    const doc = await frameDoc();
    typeInto(doc, 'basics.summary', 'Mine');
    await click('Save and publish');
    await settle();
    expect(screen.getByText('This site is still being made. Try again when it is ready.')).toBeInTheDocument();
    expect(drafts.get('site:s1')?.conflict).toBe(false);
  });
});

describe('A refusal (422)', () => {
  it('goes to the right text, in words, with its focus, and the draft stays', async () => {
    saveContent.mockRejectedValueOnce(
      reply(422, [
        { loc: ['experience', 0, 'highlights', 1], msg: 'This is longer than 500 characters.' },
        { loc: ['basics', 'website'], msg: 'This address cannot be read.' },
      ])
    );
    open();
    const doc = await frameDoc();
    typeInto(doc, 'basics.summary', 'x');
    await click('Save and publish');
    await settle();
    expect(screen.getByText('Experience 1, highlight 2: This is longer than 500 characters.')).toBeInTheDocument();
    expect(screen.getByText('Basics, website: This address cannot be read.')).toBeInTheDocument();
    expect(doc.activeElement).toBe(edit(doc, 'experience.0.highlights.1'));
    expect(draftNow()).toMatchObject({ basics: { summary: 'x' } });
    expect(drafts.get('site:s1')?.unanswered).toBeNull();
  });
});

describe('Somebody else saved, or the site was made again', () => {
  it('says so on a 409 with the conflict sentence, with both ways out', async () => {
    open();
    const doc = await frameDoc();
    typeInto(doc, 'basics.summary', 'Mine');
    text = { ...baseText(), content: { basics: { name: 'Theirs' } }, revision: 5, edited: true };
    row = { ...row, revision: 5, edited: true };
    await click('Save and publish');
    await settle();
    expect(screen.getByText('This site was changed somewhere else since you opened it. Your changes are still here, not saved.')).toBeInTheDocument();
    expect(drafts.get('site:s1')?.conflict).toBe(true);
    expect(draftNow()).toMatchObject({ basics: { summary: 'Mine' } });

    // Save mine instead: with the newest revision.
    await click('Save mine instead');
    await settle();
    expect(saveContent).toHaveBeenLastCalledWith('s1', expect.objectContaining({ revision: 5 }));
    expect(text.content).toMatchObject({ basics: { name: 'Perrin Larkhollow', summary: 'Mine' } });
    expect(screen.queryByText(/changed somewhere else/)).toBeNull();
    void doc;
  });

  it('Load the stored one asks, then throws the draft away and shows the stored page', async () => {
    open();
    const doc = await frameDoc();
    typeInto(doc, 'basics.summary', 'Mine');
    text = { ...baseText(), content: { basics: { name: 'Theirs' } }, revision: 5, edited: true };
    await click('Save and publish');
    await settle();
    await click('Load the stored one');
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText(/Your changes here are thrown away, and the stored site is shown instead. The conversation stays\.$/)).toBeInTheDocument();
    await act(async () => void fireEvent.click(within(dialog).getByRole('button', { name: 'Load the stored one' })));
    await settle();
    expect(drafts.get('site:s1')).toBeUndefined();
    expect(edit(doc, 'basics.name').textContent).toBe('Theirs');
  });

  it('a Regenerate in another tab, while there is a draft, gives the conflict once the row says so', async () => {
    const { client } = open();
    const doc = await frameDoc();
    typeInto(doc, 'basics.summary', 'Mine');
    // Another tab made the site again from the profile: a new text, a higher revision.
    text = { ...baseText(), content: { basics: { name: 'Anew' } }, revision: 2, edited: false };
    await rowIs(client, { revision: 2, edited: false });
    expect(getContent).toHaveBeenCalledTimes(2);
    expect(screen.getByText(/changed somewhere else since you opened it/)).toBeInTheDocument();
    expect(draftNow()).toMatchObject({ basics: { summary: 'Mine' } });
  });

  it('never shows the old text as the new one: no editor until the text of the row\'s revision is here', async () => {
    row = baseRow({ revision: 2 });
    let release: (v: SiteContentResponse) => void = () => undefined;
    getContent.mockImplementationOnce(async () => clone(text));
    getContent.mockImplementationOnce(() => new Promise<SiteContentResponse>((r) => (release = r)));
    open();
    await settle();
    expect(screen.queryByTitle('Portfolio')).toBeNull();
    expect(viewSite).not.toHaveBeenCalled();
    expect(getContent).toHaveBeenCalledTimes(2);
    await act(async () => release({ ...baseText(), content: { basics: { name: 'The new one' } }, revision: 2 }));
    const doc = await frameDoc();
    expect(edit(doc, 'basics.name').textContent).toBe('The new one');
    expect(viewSite).toHaveBeenCalledTimes(1);
    expect(viewSite).toHaveBeenCalledWith('s1', { basics: { name: 'The new one' } });
  });
});

describe('When an answer is lost', () => {
  it('sends exactly what was sent, and an address typed without https:// is the same as the one stored', async () => {
    // The first save is written, but the answer never comes.
    saveContent.mockImplementationOnce(async (_id, body) => {
      serverSave(body);
      throw new Error('Network Error');
    });
    const { client } = open();
    const doc = await frameDoc();
    // The row does not show the save yet: the page finds out only by sending it again.
    getSite.mockImplementation(async () => baseRow());
    typeInto(doc, 'basics.summary', 'Mine');
    await click('Save and publish');
    await settle();
    expect(screen.getByText(/it is not known whether this was saved\. Saving again is safe\./)).toBeInTheDocument();
    expect(drafts.get('site:s1')?.unanswered).toMatchObject({ basics: { summary: 'Mine' } });
    await click('Save and publish');
    await settle();
    expect(saveContent).toHaveBeenCalledTimes(2);
    expect(saveContent.mock.calls[1][1]).toEqual(saveContent.mock.calls[0][1]);
    expect(screen.queryByText(/not known whether/)).toBeNull();
    expect(screen.queryByText('Not saved yet')).toBeNull();
    expect(drafts.get('site:s1')?.base.revision).toBe(2);
    void client;
  });

  it('takes what a lost save stored as our own, though the server completed the address', async () => {
    text = { ...baseText(), content: { basics: { name: 'Perrin Larkhollow', website: 'https://perrin.example.com' } } };
    saveContent.mockImplementationOnce(async (_id, body) => {
      serverSave(body);
      throw new Error('Network Error');
    });
    const { client } = open();
    const doc = await frameDoc();
    typeInto(doc, 'basics.website', 'larkhollow.example.com');
    await click('Save and publish');
    await settle();
    expect((text.content as Obj).basics?.website).toBe('https://larkhollow.example.com');
    // The row said the text is newer, so it was looked at again: the typed address and the completed one are one value.
    void client;
    await settle();
    expect(drafts.get('site:s1')?.conflict).toBe(false);
    expect(screen.queryByText(/changed somewhere else/)).toBeNull();
    expect(screen.queryByText('Not saved yet')).toBeNull();
    expect(drafts.get('site:s1')?.base.revision).toBe(2);
  });

  it('sends the typed address again and takes the answer, without a conflict', async () => {
    saveContent.mockImplementationOnce(async (_id, body) => {
      serverSave(body);
      throw new Error('Network Error');
    });
    text = { ...baseText(), content: { basics: { name: 'Perrin Larkhollow', website: 'https://perrin.example.com' } } };
    open();
    const doc = await frameDoc();
    getSite.mockImplementation(async () => baseRow());
    typeInto(doc, 'basics.website', 'larkhollow.example.com');
    await click('Save and publish');
    await settle();
    await click('Save and publish');
    await settle();
    expect(saveContent).toHaveBeenCalledTimes(2);
    expect(drafts.get('site:s1')?.conflict).toBe(false);
    expect(screen.queryByText(/changed somewhere else/)).toBeNull();
  });
});

describe('What the page does not print is kept', () => {
  const rich = (): SiteContentResponse => ({
    content: {
      basics: { name: 'Perrin Larkhollow', linkedin: 'https://linkedin.example.com/perrin' },
      experience: [{ company: 'Fenwick Works', title: 'Engineer', location: 'Leeds' }],
      projects: [{ name: 'Lantern', url: 'https://lantern.example.com' }, { name: 'Kite' }],
      awards: [{ title: 'Golden Spanner' }],
    } as never,
    revision: 1, edited: false, printed: PRINTED,
  });

  it('sends location and url after an entry was added and one removed', async () => {
    text = rich();
    open();
    const doc = await frameDoc();
    focusText(doc, 'projects.1.name');
    await press('Project', 'Add project below');
    expect((draftNow()?.projects ?? []).length).toBe(3);
    await press('Project', 'Remove project');
    expect((draftNow()?.projects ?? []).length).toBe(2);
    typeInto(await frameDoc(), 'projects.1.name', 'Kite Two');
    await click('Save and publish');
    await settle();
    const sent = saveContent.mock.calls[0][1].content as Obj;
    expect(sent.projects).toEqual([{ name: 'Lantern', url: 'https://lantern.example.com' }, { name: 'Kite Two' }]);
    expect(sent.experience).toEqual([{ company: 'Fenwick Works', title: 'Engineer', location: 'Leeds' }]);
    expect(sent.awards).toEqual([{ title: 'Golden Spanner' }]);
    expect(sent.basics?.linkedin).toBe('https://linkedin.example.com/perrin');
  });

  it('under Add offers what the page prints and nothing else', async () => {
    text = rich();
    open();
    const doc = await frameDoc();
    focusText(doc, 'experience.0.title');
    const strip = screen.getByRole('toolbar');
    await act(async () => void fireEvent.click(within(strip).getByRole('button', { name: 'Add a field' })));
    const menu = within(strip).getByRole('menu');
    const names = within(menu).getAllByRole('menuitem').map((b) => b.textContent);
    expect(names).toEqual(['Add start date', 'Add end date', 'Add highlights']);
  });
});

describe('A kept draft', () => {
  it('survives a change of page, a reload, and is gone after Log out', async () => {
    const first = open();
    const doc = await frameDoc();
    typeInto(doc, 'basics.summary', 'Kept text');
    fireEvent.click(screen.getByText('to list'));
    await settle();
    expect(drafts.isUnsaved('site:s1')).toBe(true);
    fireEvent.click(screen.getByText('to site'));
    const again = await frameDoc();
    expect(within(bar()!).getByText('Not saved yet')).toBeInTheDocument();
    expect(edit(again, 'basics.summary').textContent).toBe('Kept text');

    first.unmount();
    open();
    const reloaded = await frameDoc();
    expect(edit(reloaded, 'basics.summary').textContent).toBe('Kept text');
    expect(screen.queryByText(/changed somewhere else/)).toBeNull();

    // Log out clears them; the next page has none.
    act(() => clearStoredDrafts());
    expect(sessionStorage.length).toBe(0);
  });

  it('is not another person\'s: it is removed, and never shown', async () => {
    const first = open();
    const doc = await frameDoc();
    typeInto(doc, 'basics.summary', 'Secret');
    first.unmount();
    open('/app/sites/s1', 'p2');
    await frameDoc();
    expect(bar()).toBeNull();
    expect(drafts.get('site:s1')).toBeUndefined();
  });

  it('a site that is gone says so, with the draft to discard', async () => {
    const first = open();
    const doc = await frameDoc();
    typeInto(doc, 'basics.summary', 'Mine');
    first.unmount();
    getSite.mockRejectedValue(reply(404, 'Site not found'));
    open();
    await settle();
    expect(screen.getByText('Site not found')).toBeInTheDocument();
    expect(screen.getByText('Your unsaved changes to it cannot be saved any more.')).toBeInTheDocument();
    await click('Discard them');
    expect(drafts.get('site:s1')).toBeUndefined();
  });
});

describe('A site that failed', () => {
  const failed = (over: Partial<SiteResponse>) => {
    row = baseRow({ status: 'failed', error_message: 'The build failed.', ...over });
  };

  it('with saved changes that were not published says so, and Retry publishes them', async () => {
    failed({ edited: true, build_from: 'content' });
    retrySite.mockResolvedValue(baseRow({ status: 'queued', edited: true, build_from: 'content' }));
    open();
    await frameDoc();
    expect(screen.getByText('The build failed.')).toBeInTheDocument();
    expect(screen.getByText('Your changes are saved, but visitors do not see them yet. Press Retry to publish them.')).toBeInTheDocument();
    await click('Retry');
    await settle();
    expect(retrySite).toHaveBeenCalledWith('s1');
  });

  it('with saved changes after a failed Regenerate says whose text it is', async () => {
    failed({ edited: true, build_from: 'profile' });
    open();
    await frameDoc();
    expect(
      screen.getByText('This is the text as you last saved it. Visitors may still see an older page. Publish this text, or press Retry to have it written anew from your profile.')
    ).toBeInTheDocument();
  });

  it('with nothing edited keeps its line and adds that the text can be changed and published', async () => {
    failed({ edited: false });
    open();
    const doc = await frameDoc();
    expect(
      screen.getByText(
        'Visitors still see the last page that was made. This is its text; if you chose another theme since, it is shown in that one. You can also change the text here and publish it.'
      )
    ).toBeInTheDocument();
    // The page can be typed in and saved: Save and publish publishes the text of a failed site too.
    typeInto(doc, 'basics.summary', 'Fixed');
    await click('Save and publish');
    await settle();
    expect(saveContent).toHaveBeenCalledTimes(1);
  });
});

describe('Regenerate and Make again', () => {
  const stale = () => {
    row = baseRow({ stale: true });
  };

  it('refuses while there are changes that are not saved, and says so', async () => {
    stale();
    const doc = await (async () => {
      open();
      return frameDoc();
    })();
    typeInto(doc, 'basics.summary', 'Mine');
    fireEvent.click(screen.getByRole('button', { name: /Regenerate/ }));
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent('You have changes that are not saved. Save or discard them first.');
    expect(within(dialog).getByRole('button', { name: 'Regenerate' })).toBeDisabled();
  });

  it('says that the changes made on the page are replaced and kept as an earlier version', async () => {
    row = baseRow({ stale: true, edited: true });
    open();
    await frameDoc();
    fireEvent.click(screen.getByRole('button', { name: /Regenerate/ }));
    expect(screen.getByRole('dialog')).toHaveTextContent('The changes you made on this page are replaced. The old text is kept under Earlier versions.');
    expect(within(screen.getByRole('dialog')).getByRole('button', { name: 'Regenerate' })).toBeEnabled();
  });

  it('a targeted site a model wrote and nobody edited says the old text is kept', async () => {
    row = baseRow({ id: 's2', type: 'targeted', job_posting_id: 'j1', tailored: true, job_posting_title: 'Staff Engineer', job_posting_company: 'Acme' });
    getContent.mockResolvedValue(clone(text));
    open('/app/sites/s2');
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Make again' }));
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent('The old text is kept under Earlier versions.');
    expect(dialog).not.toHaveTextContent(/changes you made/);
    expect(screen.getByText('Changes here are on this site only. Its address stays the same.')).toBeInTheDocument();
  });

  it('a targeted site not tailored and nobody edited says nothing of a version', async () => {
    row = baseRow({ id: 's2', type: 'targeted', job_posting_id: 'j1', tailored: false, job_posting_title: 'Staff Engineer' });
    open('/app/sites/s2');
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Make again' }));
    expect(screen.getByRole('dialog')).not.toHaveTextContent(/Earlier versions/);
  });
});

describe('Earlier versions', () => {
  const listed = () => {
    getVersions.mockResolvedValue([{ id: 'v1', reason: 'edit', created_at: '2026-12-02T10:00:00Z' }]);
    getVersion.mockResolvedValue({ id: 'v1', reason: 'edit', created_at: '2026-12-02T10:00:00Z', content: { basics: { name: 'Before' } } });
    putBack.mockImplementation(async () => {
      text = { ...text, content: { basics: { name: 'Before' } }, revision: text.revision + 1, edited: true };
      row = { ...row, status: 'queued', build_from: 'content', revision: text.revision, edited: true };
      return { ...clone(text), site: clone(row) };
    });
  };
  const look = async () => {
    await settle();
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: /Look at the version of/ })));
    await settle();
  };

  it('puts a version back, publishes it, and says Published. when done', async () => {
    listed();
    const { client } = open();
    await frameDoc();
    await look();
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('Visitors see this version once it is published.')).toBeInTheDocument();
    await act(async () => void fireEvent.click(within(dialog).getByRole('button', { name: 'Put back and publish' })));
    await settle();
    expect(putBack).toHaveBeenCalledWith('s1', 'v1', 1);
    expect(within(bar()!).getByText('Publishing…')).toBeInTheDocument();
    await rowIs(client, { status: 'ready' });
    expect(within(bar()!).getByText('Published.')).toBeInTheDocument();
  });

  it('is off while the page is being published, with the reason', async () => {
    listed();
    text = { ...baseText(), revision: 2, edited: true };
    row = baseRow({ status: 'queued', build_from: 'content', revision: 2, edited: true });
    open();
    await frameDoc();
    await look();
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText(STILL)).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Put back and publish' })).toBeDisabled();
  });

  it('is off while there are changes that are not saved', async () => {
    listed();
    open();
    const doc = await frameDoc();
    typeInto(doc, 'basics.summary', 'Mine');
    await look();
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('You have changes that are not saved. Save or discard them first.')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Put back and publish' })).toBeDisabled();
  });
});

describe('The row follows the text', () => {
  it('a put back whose answer is lost, while the server publishes it: Publishing…, then Published. when the row says ready', async () => {
    getVersions.mockResolvedValue([{ id: 'v1', reason: 'edit', created_at: '2026-12-02T10:00:00Z' }]);
    getVersion.mockResolvedValue({ id: 'v1', reason: 'edit', created_at: '2026-12-02T10:00:00Z', content: { basics: { name: 'Before' } } });
    putBack.mockImplementationOnce(async () => {
      text = { ...text, content: { basics: { name: 'Before' } }, revision: 2, edited: true };
      row = { ...row, status: 'queued', build_from: 'content', revision: 2, edited: true };
      throw new Error('Network Error');
    });
    const { client } = open();
    await frameDoc();
    await settle();
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: /Look at the version of/ })));
    await settle();
    await act(async () => void fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Put back and publish' })));
    await settle();
    await settle();
    // The text and the row were both looked at again.
    expect(within(bar()!).getByText('Publishing…')).toBeInTheDocument();
    expect(screen.queryByText('Published.')).toBeNull();
    await rowIs(client, { status: 'ready' });
    expect(within(bar()!).getByText('Published.')).toBeInTheDocument();
  });

  it('a put back that never arrived does not say Published.', async () => {
    getVersions.mockResolvedValue([{ id: 'v1', reason: 'edit', created_at: '2026-12-02T10:00:00Z' }]);
    getVersion.mockResolvedValue({ id: 'v1', reason: 'edit', created_at: '2026-12-02T10:00:00Z', content: { basics: { name: 'Before' } } });
    putBack.mockRejectedValueOnce(new Error('Network Error'));
    open();
    await frameDoc();
    await settle();
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: /Look at the version of/ })));
    await settle();
    await act(async () => void fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Put back and publish' })));
    await settle();
    await settle();
    expect(screen.getByRole('dialog')).toHaveTextContent('It is not known whether this was put back.');
    expect(screen.queryByText('Published.')).toBeNull();
  });

  it('a save that meets "still being published" from another tab asks for the row, which then says Publishing…', async () => {
    const { client } = open();
    const doc = await frameDoc();
    // Another tab saved and the row here still says ready.
    text = { ...baseText(), revision: 2, edited: true };
    row = { ...row, status: 'queued', build_from: 'content', revision: 2, edited: true };
    typeInto(doc, 'basics.summary', 'Mine');
    await click('Save and publish');
    await settle();
    expect(screen.getAllByText(PUBLISHING).length).toBeGreaterThan(0);
    expect(within(bar()!).getByText('Publishing…')).toBeInTheDocument();
    void client;
  });

  it('does not say Published. while the row is behind the text', async () => {
    const { client } = open();
    const doc = await frameDoc();
    typeInto(doc, 'basics.summary', 'Mine');
    await click('Save and publish');
    await settle();
    // A row from before the save (a slow answer): the text is newer than the row.
    getSite.mockImplementation(async () => baseRow({ status: 'ready' }));
    await act(async () => void (await client.refetchQueries({ queryKey: ['sites', 's1'] })));
    await settle();
    expect(screen.queryByText('Published.')).toBeNull();
    // The page asked for the row again by itself; now it says the text was published.
    getSite.mockImplementation(async () => clone({ ...row, status: 'ready' }));
    await act(async () => void (await client.refetchQueries({ queryKey: ['sites', 's1'] })));
    await settle();
    expect(within(bar()!).getByText('Published.')).toBeInTheDocument();
  });
});

describe('A saved text that never became public', () => {
  const stuck = (over: Partial<SiteResponse> = {}) => {
    text = { ...baseText(), revision: 2, edited: true };
    row = baseRow({ status: 'failed', error_message: 'The build failed.', edited: true, build_from: 'profile', revision: 2, ...over });
  };

  it('has Publish this text, which sends the stored text with its revision and says Publishing…', async () => {
    stuck();
    open();
    await frameDoc();
    await click('Publish this text');
    await settle();
    expect(saveContent).toHaveBeenCalledWith('s1', { revision: 2, content: text.content, reason: 'edit' });
    expect(within(bar()!).getByText('Publishing…')).toBeInTheDocument();
  });

  it('says it is not known when the answer is lost, until the row says that it is being published', async () => {
    stuck();
    saveContent.mockRejectedValueOnce(new Error('Network Error'));
    const { client } = open();
    await frameDoc();
    const asked = getSite.mock.calls.length;
    await click('Publish this text');
    await settle();
    const unknown = /it is not known whether this is being published. Pressing it again is safe./;
    expect(screen.getByText(unknown)).toBeInTheDocument();
    expect(getSite.mock.calls.length).toBeGreaterThan(asked);
    await rowIs(client, { status: 'queued', build_from: 'content', error_message: null });
    expect(within(bar()!).getByText('Publishing…')).toBeInTheDocument();
    expect(screen.queryByText(unknown)).toBeNull();
  });

  it('has it off while there are changes that are not saved', async () => {
    stuck();
    open();
    const doc = await frameDoc();
    typeInto(doc, 'basics.summary', 'Mine');
    expect(screen.getByRole('button', { name: 'Publish this text' })).toBeDisabled();
  });

  it('asks before Retry writes the text anew, and Cancel changes nothing', async () => {
    stuck();
    retrySite.mockResolvedValue(baseRow({ status: 'queued' }));
    open();
    await frameDoc();
    await click('Retry');
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent('Its text is written anew from your profile as it is now.');
    expect(dialog).toHaveTextContent('The changes you made on this page are replaced. The old text is kept under Earlier versions.');
    expect(retrySite).not.toHaveBeenCalled();
    await act(async () => void fireEvent.click(within(dialog).getByRole('button', { name: 'Retry' })));
    await settle();
    expect(retrySite).toHaveBeenCalledWith('s1');
  });

  it('a targeted site whose posting is gone retries without a question, with its own sentence and no Make again', async () => {
    stuck({ id: 's2', type: 'targeted', job_posting_id: null, job_posting_title: null });
    retrySite.mockResolvedValue(baseRow({ status: 'queued' }));
    open('/app/sites/s2');
    await settle();
    expect(screen.getByText('This is the text as you last saved it. Visitors may still see an older page. Press Retry to publish it.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Make again' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Publish this text' })).toBeNull();
    await click('Retry');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(retrySite).toHaveBeenCalledWith('s2');
  });

  it('not edited, and its last try was publishing the text: does not say that visitors see it', async () => {
    stuck({ edited: false, build_from: 'content' });
    open();
    await settle();
    expect(
      screen.getByText('Visitors may still see an older page. Press Retry to publish this text, or change it here and publish it.')
    ).toBeInTheDocument();
  });

  it('not edited and the posting gone says to press Retry', async () => {
    stuck({ id: 's2', type: 'targeted', job_posting_id: null, edited: false });
    open('/app/sites/s2');
    await settle();
    expect(
      screen.getByText('Visitors still see the last page that was made. This is its text. Press Retry to publish it again, or change the text here and publish it.')
    ).toBeInTheDocument();
  });
});

describe('The view follows the theme', () => {
  it('asks for a new view when the row\'s theme changes, though the text is equal', async () => {
    const { client } = open();
    await frameDoc();
    expect(viewSite).toHaveBeenCalledTimes(1);
    await rowIs(client, { theme: 'jade' });
    expect(viewSite).toHaveBeenCalledTimes(2);
    expect(viewSite).toHaveBeenLastCalledWith('s1', text.content);
  });

  it('also on a page that is opened a second time, with the row and the text still held', async () => {
    const { client, unmount } = open();
    await frameDoc();
    unmount();
    viewSite.mockClear();
    render(<Tree client={client} path="/app/sites/s1" person="p1" />);
    await frameDoc();
    const before = viewSite.mock.calls.length;
    await rowIs(client, { theme: 'jade' });
    expect(viewSite).toHaveBeenCalledTimes(before + 1);
  });

  it('asks for the draft\'s view when there are unsaved changes', async () => {
    const { client } = open();
    const doc = await frameDoc();
    typeInto(doc, 'basics.summary', 'Mine');
    await rowIs(client, { theme: 'jade' });
    expect(viewSite).toHaveBeenLastCalledWith('s1', expect.objectContaining({ basics: expect.objectContaining({ summary: 'Mine' }) }));
  });
});
