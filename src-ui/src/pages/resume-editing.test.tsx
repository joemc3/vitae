import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import ResumePage from '@/pages/resume';
import ResumesPage from '@/pages/resumes';
import { DraftsProvider, useDrafts } from '@/contexts/drafts-context';
import { ChatsProvider, useChats } from '@/contexts/chats-context';
import { getText } from '@/components/page-editor/draft';
import * as api from '@/services/api';
import type { ResumeContentResponse, ResumeResponse } from '@/types/resume';

vi.mock('@/services/api', () => ({
  getResume: vi.fn(),
  getResumes: vi.fn(),
  getResumeContent: vi.fn(),
  getResumeVersions: vi.fn(async () => []),
  viewResume: vi.fn(),
  saveResumeContent: vi.fn(),
  renderResume: vi.fn(),
  downloadResume: vi.fn(),
  deleteResume: vi.fn(),
  isLeaving: vi.fn(() => false),
  isStoringStopped: vi.fn(() => false),
}));
vi.mock('@/hooks/use-job-postings', () => ({ useJobPostings: () => ({ data: [] }) }));

const getResume = vi.mocked(api.getResume);
const getResumes = vi.mocked(api.getResumes);
const getContent = vi.mocked(api.getResumeContent);
const viewResume = vi.mocked(api.viewResume);
const saveContent = vi.mocked(api.saveResumeContent);
const renderResume = vi.mocked(api.renderResume);
const deleteResume = vi.mocked(api.deleteResume);

const settle = async () => {
  for (let i = 0; i < 4; i++) await act(() => new Promise((r) => setTimeout(r, 20)));
};

const CSP = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'">';
type Obj = { summary?: string; experience?: { company?: string; title?: string; start_date?: string; bullets?: string[] }[] };
const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;');
// A view of a content, marked as the server's are.
function viewOf(c: Obj): string {
  const bullets = (c.experience?.[0]?.bullets ?? [])
    .map((t: string, i: number) => `<li><span data-edit="experience.0.bullets.${i}">${esc(t)}</span></li>`)
    .join('');
  return `<!doctype html><html><head>${CSP}</head><body><span data-edit="summary">${esc(c.summary ?? '')}</span><span data-edit="experience.0.company">${esc(c.experience?.[0]?.company ?? '')}</span><ul>${bullets}</ul></body></html>`;
}

const row = (over: Partial<ResumeResponse> = {}): ResumeResponse => ({
  id: 'r1', type: 'general', theme: 'onyx', page_target: 2, actual_pages: 2, status: 'ready',
  error_message: null, stale: false, on_portfolio: false, newest_general: false,
  job_posting_id: null, job_posting_title: null,
  generated_at: '2026-12-01T12:00:00Z', created_at: '2026-12-01T12:00:00Z', ...over,
});
const stored = (over: Partial<ResumeContentResponse> = {}): ResumeContentResponse => ({
  content: { summary: 'Hello', experience: [{ company: 'Acme', bullets: ['one', 'two'] }] },
  revision: 1, pdf_revision: 1, render_error: null, pages: 2, page_target: 2, public: false, ...over,
});
let server: ResumeContentResponse;
const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v));
const reply = (status: number, detail: unknown) => ({ response: { status, data: { detail } } });

let drafts: ReturnType<typeof useDrafts>;
let chats: ReturnType<typeof useChats>;
function Probe() {
  drafts = useDrafts();
  chats = useChats();
  return null;
}

function Tree({ client, path, person = 'p1' }: { client: QueryClient; path: string; person?: string }) {
  return (
    <QueryClientProvider client={client}>
      <DraftsProvider personId={person}><ChatsProvider personId={person}>
        <Probe />
        <MemoryRouter initialEntries={[path]}>
          <Link to="/app/resumes">to list</Link>
          <Link to="/app/resumes/r1">to resume</Link>
          <Routes>
            <Route path="/app/resumes" element={<ResumesPage />} />
            <Route path="/app/resumes/:id" element={<ResumePage />} />
          </Routes>
        </MemoryRouter>
      </ChatsProvider></DraftsProvider>
    </QueryClientProvider>
  );
}
const newClient = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });
function open(path = '/app/resumes/r1', person = 'p1') {
  const client = newClient();
  const view = render(<Tree client={client} path={path} person={person} />);
  return { client, ...view };
}

// jsdom does not load srcdoc: write the document by hand, as the browser would have.
async function frameDoc(): Promise<Document> {
  await settle();
  const f = screen.getByTitle('General resume') as HTMLIFrameElement;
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
const typeInto = (doc: Document, path: string, text: string) =>
  act(() => {
    const el = edit(doc, path);
    el.textContent = text;
    fireEvent.input(el);
  });
const click = (name: string | RegExp) => act(async () => void fireEvent.click(screen.getByRole('button', { name })));
const bar = () => screen.queryByTestId('save-bar');
const draftNow = () => drafts.get('resume:r1')?.now as Obj | undefined;

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(api.isLeaving).mockReturnValue(false);
  server = stored();
  getResume.mockResolvedValue(row());
  getResumes.mockResolvedValue([row()]);
  getContent.mockImplementation(async () => clone(server));
  viewResume.mockImplementation(async (_id, c) => ({ html: viewOf(c as Obj) }));
  saveContent.mockImplementation(async (_id, body) => {
    if (body.revision !== server.revision) throw reply(409, 'This resume was changed. Nothing was saved.');
    server = { ...server, content: clone(body.content), revision: server.revision + 1 };
    return clone(server);
  });
  renderResume.mockImplementation(async () => clone(server));
});
afterEach(() => {
  vi.useRealTimers();
});

describe('Typing and saving', () => {
  it('has no bar until something changes, and a line saying how to start', async () => {
    open();
    await frameDoc();
    expect(bar()).toBeNull();
    expect(screen.getByText('Click a text to change it.')).toBeInTheDocument();
  });

  it('says "Not saved yet", saves the draft with the revision it began from, and is clean afterwards', async () => {
    open();
    const doc = await frameDoc();
    typeInto(doc, 'summary', 'Hello there');
    expect(within(bar()!).getByText('Not saved yet')).toBeInTheDocument();
    await click('Save');
    await settle();
    expect(saveContent).toHaveBeenCalledTimes(1);
    expect(saveContent).toHaveBeenCalledWith('r1', {
      revision: 1,
      content: { summary: 'Hello there', experience: [{ company: 'Acme', bullets: ['one', 'two'] }] },
      reason: 'edit',
    });
    expect(screen.queryByText('Not saved yet')).toBeNull();
    expect(draftNow()).toMatchObject({ summary: 'Hello there' });
    expect(drafts.hasUnsaved).toBe(false);
    expect(sessionStorage.length).toBe(0);
  });

  it('lets typing go on with the documents line and Left out above the page', async () => {
    getResume.mockResolvedValue(
      row({ documents: [{ id: 'a', name: 'a.pdf' }], left_out: [{ section: 'skills', label: 'Go' }] })
    );
    open();
    const doc = await frameDoc();
    expect(screen.getByText('Made from 1 document: a.pdf')).toBeInTheDocument();
    typeInto(doc, 'summary', 'Hello again');
    expect(within(bar()!).getByText('Not saved yet')).toBeInTheDocument();
    expect(screen.getByText(/Left out: 1 entry/)).toBeInTheDocument();
  });

  it('cancels asking for the stored text before it saves', async () => {
    const { client } = open();
    const doc = await frameDoc();
    typeInto(doc, 'summary', 'Hello there');
    const cancel = vi.spyOn(client, 'cancelQueries');
    await click('Save');
    await settle();
    expect(cancel).toHaveBeenCalledWith({ queryKey: ['resume-content', 'r1'] });
  });

  it('takes the stored text (trimmed) into the draft when nothing was typed since, and draws the page again', async () => {
    server = stored({ content: { summary: 'Hello', experience: [{ company: 'Acme', bullets: ['one', 'two', 'three'] }] } });
    saveContent.mockImplementation(async (_id, body) => {
      // The server drops the empty bullet: the indexes change.
      const bullets = (body.content.experience?.[0]?.bullets ?? []).filter((b: string) => b.trim());
      server = { ...server, content: { ...clone(body.content), experience: [{ company: 'Acme', bullets }] }, revision: 2 };
      return clone(server);
    });
    open();
    const doc = await frameDoc();
    typeInto(doc, 'experience.0.bullets.1', '');
    viewResume.mockClear();
    await click('Save');
    await settle();
    expect(getText(draftNow(), 'experience.0.bullets.1')).toBe('three');
    expect(getText(draftNow(), 'experience.0.bullets.2')).toBeUndefined();
    // The page is drawn again, for the stored content.
    expect(viewResume).toHaveBeenCalledTimes(1);
    expect(viewResume.mock.calls[0][1]).toMatchObject({ experience: [{ bullets: ['one', 'three'] }] });
    expect(edit(doc, 'experience.0.bullets.1').textContent).toBe('three');
    expect(edit(doc, 'experience.0.bullets.2')).toBeNull();
  });

  it('lets typing go on during a save, keeps it, and saves it with the new revision next', async () => {
    let finish: (v: ResumeContentResponse) => void = () => {};
    saveContent.mockImplementationOnce(
      (_id, body) =>
        new Promise((resolve) => {
          finish = (v) => resolve(v);
          server = { ...server, content: clone(body.content), revision: 2 };
        })
    );
    open();
    const doc = await frameDoc();
    typeInto(doc, 'summary', 'First');
    await click('Save');
    expect(screen.getByRole('button', { name: 'Save' })).toHaveAttribute('aria-disabled', 'true');
    typeInto(doc, 'summary', 'First and more');
    await act(async () => finish(clone(server)));
    await settle();
    // What was typed since stays, and is the next thing to save.
    expect(draftNow()).toMatchObject({ summary: 'First and more' });
    expect(edit(doc, 'summary').textContent).toBe('First and more');
    expect(within(bar()!).getByText('Not saved yet')).toBeInTheDocument();
    await click('Save');
    await settle();
    expect(saveContent).toHaveBeenLastCalledWith('r1', expect.objectContaining({ revision: 2 }));
    expect(screen.queryByText('Not saved yet')).toBeNull();
  });

  it('saves again only one at a time', async () => {
    saveContent.mockImplementation(() => new Promise(() => {}));
    open();
    const doc = await frameDoc();
    typeInto(doc, 'summary', 'x');
    await click('Save');
    expect(screen.getByRole('button', { name: 'Save' })).toHaveAttribute('aria-disabled', 'true');
    expect(saveContent).toHaveBeenCalledTimes(1);
  });

  it('says Save and publish for a resume visitors download, with the reason', async () => {
    server = stored({ public: true });
    open();
    const doc = await frameDoc();
    typeInto(doc, 'summary', 'x');
    expect(screen.getByRole('button', { name: 'Save and publish' })).toBeInTheDocument();
    expect(screen.getByText('Visitors to your portfolio download this PDF.')).toBeInTheDocument();
  });

  it('Undo and Redo work from the bar, also after a save as far as there are steps; Discard asks first', async () => {
    open();
    const doc = await frameDoc();
    typeInto(doc, 'summary', 'Hello there');
    expect(screen.getByRole('button', { name: 'Redo' })).toHaveAttribute('aria-disabled', 'true');
    await click('Undo');
    expect(draftNow()).toMatchObject({ summary: 'Hello' });
    expect(edit(doc, 'summary').textContent).toBe('Hello');
    await click('Redo');
    expect(draftNow()).toMatchObject({ summary: 'Hello there' });
    await click('Save');
    await settle();
    expect(screen.getByRole('button', { name: 'Undo' })).toBeEnabled();
    await click('Undo');
    expect(within(bar()!).getByText('Not saved yet')).toBeInTheDocument();
    await click('Discard');
    expect(screen.getByText('Discard your changes?')).toBeInTheDocument();
    await click('Keep my changes');
    expect(draftNow()).toMatchObject({ summary: 'Hello' });
    expect(within(bar()!).getByText('Not saved yet')).toBeInTheDocument();
    await click('Discard');
    await click(/^Discard$/); // the dialog's own button
  });

  it('Discard throws the draft away and draws the stored page', async () => {
    open();
    const doc = await frameDoc();
    typeInto(doc, 'summary', 'Hello there');
    viewResume.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    const dialog = screen.getByRole('dialog');
    await act(async () => void fireEvent.click(within(dialog).getByRole('button', { name: 'Discard' })));
    await settle();
    expect(drafts.get('resume:r1')).toBeUndefined();
    expect(edit(doc, 'summary').textContent).toBe('Hello');
    expect(viewResume).toHaveBeenCalledWith('r1', server.content);
    expect(bar()).toBeNull();
  });
});

describe('When an answer is lost', () => {
  it('says it is not known, then sends exactly what was sent, and after it what was typed since', async () => {
    // The first save is written, but the answer never comes.
    saveContent.mockImplementationOnce(async (_id, body) => {
      server = { ...server, content: clone(body.content), revision: 2 };
      throw new Error('Network Error');
    });
    open();
    const doc = await frameDoc();
    typeInto(doc, 'summary', 'First');
    await click('Save');
    await settle();
    expect(screen.getByText(/it is not known whether this was saved\. Saving again is safe\./)).toBeInTheDocument();
    expect(drafts.get('resume:r1')?.unanswered).toMatchObject({ summary: 'First' });
    expect(sessionStorage.getItem('vitae.draft.p1.resume.r1')).toContain('"unanswered"');

    typeInto(doc, 'summary', 'First, then more');
    await click('Save');
    await settle();
    expect(saveContent).toHaveBeenCalledTimes(3);
    // The same content with the same revision again (the server says: already stored)...
    expect(saveContent.mock.calls[1][1]).toEqual(saveContent.mock.calls[0][1]);
    // ... and then what was typed since, on the new revision.
    expect(saveContent.mock.calls[2][1]).toMatchObject({ revision: 2, content: { summary: 'First, then more' } });
    expect(server.content).toMatchObject({ summary: 'First, then more' });
    expect(screen.queryByText('Not saved yet')).toBeNull();
    expect(screen.queryByText(/not known whether/)).toBeNull();
    expect(drafts.get('resume:r1')?.unanswered).toBeNull();
  });

  it('treats a server error like no answer', async () => {
    saveContent.mockRejectedValueOnce(reply(502, '<html>'));
    open();
    const doc = await frameDoc();
    typeInto(doc, 'summary', 'x');
    await click('Save');
    await settle();
    expect(screen.getByText(/it is not known whether this was saved/)).toBeInTheDocument();
    // Saving again works, and says nothing more.
    await click('Save');
    await settle();
    expect(screen.queryByText(/not known whether/)).toBeNull();
    expect(saveContent).toHaveBeenCalledTimes(2);
  });

  it('goes on with the typed text when the earlier save is refused: a 409 or a 422 clears it', async () => {
    saveContent.mockRejectedValueOnce(new Error('Network Error'));
    open();
    const doc = await frameDoc();
    typeInto(doc, 'summary', 'First');
    await click('Save');
    await settle();
    // Now the resend is refused for the content (422); the typed text is then sent by itself.
    saveContent.mockRejectedValueOnce(reply(422, [{ loc: ['summary'], msg: 'Too odd.' }]));
    typeInto(doc, 'summary', 'Second');
    await click('Save');
    await settle();
    expect(saveContent).toHaveBeenCalledTimes(3);
    expect(saveContent.mock.calls[2][1]).toMatchObject({ content: { summary: 'Second' } });
    expect(drafts.get('resume:r1')?.unanswered).toBeNull();
  });
});

describe('Somebody else saved (409)', () => {
  const someoneElse = () => {
    server = stored({
      content: { summary: 'Theirs', experience: [{ company: 'Acme', bullets: ['one', 'two'] }] },
      revision: 5, pdf_revision: 5,
    });
  };

  async function conflict() {
    open();
    const doc = await frameDoc();
    typeInto(doc, 'summary', 'Mine');
    someoneElse();
    await click('Save');
    await settle();
    return doc;
  }

  it('says so, keeps the draft, and offers the two ways', async () => {
    await conflict();
    expect(
      screen.getByText('This resume was changed somewhere else since you opened it. Your changes are still here, not saved.')
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Load the stored one' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save mine instead' })).toBeInTheDocument();
    expect(draftNow()).toMatchObject({ summary: 'Mine' });
    expect(screen.getByRole('button', { name: 'Save' })).toHaveAttribute('aria-disabled', 'true');
    expect(drafts.get('resume:r1')?.conflict).toBe(true);
  });

  it('Load the stored one asks, then throws the draft away and shows the stored page', async () => {
    const doc = await conflict();
    viewResume.mockClear();
    await click('Load the stored one');
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('Load the stored one?')).toBeInTheDocument();
    expect(within(dialog).getByText(/Your changes here are thrown away/)).toBeInTheDocument();
    await act(async () => void fireEvent.click(within(dialog).getByRole('button', { name: 'Load the stored one' })));
    await settle();
    expect(drafts.get('resume:r1')).toBeUndefined();
    expect(edit(doc, 'summary').textContent).toBe('Theirs');
    expect(bar()).toBeNull();
    expect(saveContent).toHaveBeenCalledTimes(1);
  });

  it('Save mine instead takes the newest revision and saves with it', async () => {
    await conflict();
    await click('Save mine instead');
    await settle();
    expect(saveContent).toHaveBeenCalledTimes(2);
    expect(saveContent.mock.calls[1][1]).toMatchObject({ revision: 5, content: { summary: 'Mine' } });
    expect(server.content).toMatchObject({ summary: 'Mine' });
    expect(screen.queryByText(/changed somewhere else/)).toBeNull();
    expect(screen.queryByText('Not saved yet')).toBeNull();
  });

  it('goes on without a word when what is stored is the draft: it was our own save', async () => {
    saveContent.mockImplementationOnce(async (_id, body) => {
      server = { ...server, content: clone(body.content), revision: 2 };
      throw reply(409, 'This resume was changed. Nothing was saved.');
    });
    open();
    const doc = await frameDoc();
    typeInto(doc, 'summary', 'Mine');
    await click('Save');
    await settle();
    expect(screen.queryByText(/changed somewhere else/)).toBeNull();
    expect(screen.queryByText('Not saved yet')).toBeNull();
    expect(drafts.get('resume:r1')?.base.revision).toBe(2);
    expect(saveContent).toHaveBeenCalledTimes(1);
  });

  it('shows the server\'s sentence when the PDF is still being made', async () => {
    saveContent.mockRejectedValueOnce(reply(409, 'This resume is still being made. Try again when it is ready.'));
    open();
    const doc = await frameDoc();
    typeInto(doc, 'summary', 'Mine');
    await click('Save');
    await settle();
    expect(screen.getByText('This resume is still being made. Try again when it is ready.')).toBeInTheDocument();
    expect(screen.queryByText(/changed somewhere else/)).toBeNull();
    expect(draftNow()).toMatchObject({ summary: 'Mine' });
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
  });

  it('says what could not be looked at when the stored text cannot be loaded', async () => {
    saveContent.mockRejectedValueOnce(reply(409, 'Another revision.'));
    open();
    const doc = await frameDoc();
    typeInto(doc, 'summary', 'Mine');
    getContent.mockRejectedValue(new Error('Network Error'));
    await click('Save');
    await settle();
    expect(screen.getByText(/What is stored could not be looked at/)).toBeInTheDocument();
    expect(draftNow()).toMatchObject({ summary: 'Mine' });
  });
});

describe('A refusal (422)', () => {
  it('shows each sentence with its place in words, focuses the first, and keeps the draft', async () => {
    saveContent.mockRejectedValueOnce(
      reply(422, [
        { loc: ['experience', 0, 'bullets', 1], msg: 'This is longer than 500 characters.' },
        { loc: ['summary'], msg: 'That is not text.' },
      ])
    );
    open();
    const doc = await frameDoc();
    typeInto(doc, 'summary', 'x');
    await click('Save');
    await settle();
    expect(screen.getByText('Experience 1, bullet 2: This is longer than 500 characters.')).toBeInTheDocument();
    expect(screen.getByText('Summary: That is not text.')).toBeInTheDocument();
    expect(doc.activeElement).toBe(edit(doc, 'experience.0.bullets.1'));
    expect(draftNow()).toMatchObject({ summary: 'x' });
    expect(drafts.get('resume:r1')?.unanswered).toBeNull();
    // Saving again (the text was changed) clears the sentences.
    await click('Save');
    await settle();
    expect(screen.queryByText(/longer than 500/)).toBeNull();
  });

  it('says a sentence for any other refusal, and keeps the draft', async () => {
    saveContent.mockRejectedValueOnce(reply(400, 'This resume cannot be changed.'));
    open();
    const doc = await frameDoc();
    typeInto(doc, 'summary', 'x');
    await click('Save');
    await settle();
    expect(screen.getByText('This resume cannot be changed.')).toBeInTheDocument();
    expect(draftNow()).toMatchObject({ summary: 'x' });
  });
});

describe('A kept draft', () => {
  it('survives a change of page', async () => {
    open();
    const doc = await frameDoc();
    typeInto(doc, 'summary', 'Kept text');
    fireEvent.click(screen.getByText('to list'));
    await settle();
    expect(screen.getByText('Not saved yet')).toBeInTheDocument();
    fireEvent.click(screen.getByText('to resume'));
    const again = await frameDoc();
    expect(within(bar()!).getByText('Not saved yet')).toBeInTheDocument();
    expect(edit(again, 'summary').textContent).toBe('Kept text');
    expect(viewResume).toHaveBeenLastCalledWith('r1', expect.objectContaining({ summary: 'Kept text' }));
  });

  it('is found again after a reload, and says nothing when the stored text has not moved', async () => {
    const first = open();
    const doc = await frameDoc();
    typeInto(doc, 'summary', 'Kept text');
    first.unmount();
    open();
    const again = await frameDoc();
    expect(edit(again, 'summary').textContent).toBe('Kept text');
    expect(within(bar()!).getByText('Not saved yet')).toBeInTheDocument();
    expect(screen.queryByText(/changed somewhere else/)).toBeNull();
  });

  it('is found after a reload with the notice at once when the stored text has moved on', async () => {
    const first = open();
    const doc = await frameDoc();
    typeInto(doc, 'summary', 'Kept text');
    first.unmount();
    server = stored({ content: { summary: 'Theirs', experience: [] }, revision: 4, pdf_revision: 4 });
    open();
    await frameDoc();
    expect(screen.getByText(/changed somewhere else since you opened it/)).toBeInTheDocument();
    expect(draftNow()).toMatchObject({ summary: 'Kept text' });
  });

  it('takes a higher revision that is the draft itself (our own save came through) without a notice', async () => {
    const first = open();
    const doc = await frameDoc();
    typeInto(doc, 'summary', 'Kept text');
    first.unmount();
    server = stored({ content: { summary: 'Kept text', experience: [{ company: 'Acme', bullets: ['one', 'two'] }] }, revision: 2 });
    open();
    await frameDoc();
    await settle();
    expect(screen.queryByText(/changed somewhere else/)).toBeNull();
    expect(screen.queryByText('Not saved yet')).toBeNull();
    expect(drafts.get('resume:r1')?.base.revision).toBe(2);
  });

  it('takes what a lost save stored when the kept draft was a lost save', async () => {
    saveContent.mockRejectedValueOnce(new Error('Network Error'));
    const first = open();
    const doc = await frameDoc();
    typeInto(doc, 'summary', 'Sent');
    await click('Save');
    await settle();
    typeInto(doc, 'summary', 'Sent and typed');
    first.unmount();
    // The lost save was written after all.
    server = stored({ content: { summary: 'Sent', experience: [{ company: 'Acme', bullets: ['one', 'two'] }] }, revision: 2 });
    open();
    await frameDoc();
    await settle();
    expect(screen.queryByText(/changed somewhere else/)).toBeNull();
    expect(draftNow()).toMatchObject({ summary: 'Sent and typed' });
    expect(drafts.get('resume:r1')?.base.revision).toBe(2);
    expect(drafts.get('resume:r1')?.unanswered).toBeNull();
  });

  it('ignores an answer older than what the draft began from', async () => {
    const first = open();
    const doc = await frameDoc();
    typeInto(doc, 'summary', 'Kept text');
    await click('Save');
    await settle();
    expect(drafts.get('resume:r1')?.base.revision).toBe(2);
    typeInto(doc, 'summary', 'Kept text more');
    // An old answer (revision 1) arrives late.
    await act(async () => {
      first.client.setQueryData(['resume-content', 'r1'], stored());
    });
    await settle();
    expect(screen.queryByText(/changed somewhere else/)).toBeNull();
    expect(draftNow()).toMatchObject({ summary: 'Kept text more' });
    expect(drafts.get('resume:r1')?.base.revision).toBe(2);
  });

  it('is not another person\'s: it is removed, and never shown', async () => {
    const first = open();
    const doc = await frameDoc();
    typeInto(doc, 'summary', 'Secret');
    first.unmount();
    open('/app/resumes/r1', 'p2');
    await frameDoc();
    expect(bar()).toBeNull();
    expect(drafts.get('resume:r1')).toBeUndefined();
    expect(sessionStorage.getItem('vitae.draft.p1.resume.r1')).toBeNull();
  });

  it('makes a resume that is gone say so, with the draft to discard', async () => {
    getResume.mockRejectedValue(reply(404, 'Resume not found'));
    const client = newClient();
    render(
      <QueryClientProvider client={client}>
        <DraftsProvider personId="p1"><ChatsProvider personId="p1">
          <Probe />
          <MemoryRouter initialEntries={['/app/resumes/r1']}>
            <Routes>
              <Route path="/app/resumes/:id" element={<ResumePage />} />
            </Routes>
          </MemoryRouter>
        </ChatsProvider></DraftsProvider>
      </QueryClientProvider>
    );
    await settle();
    expect(screen.getByText('Resume not found')).toBeInTheDocument();
    expect(screen.queryByText(/cannot be saved any more/)).toBeNull();
    act(() => {
      drafts.edit('resume:r1', { content: { summary: 'a' }, revision: 1 }, (s) => ({ ...s, now: { summary: 'b' } }));
    });
    expect(screen.getByText('Your unsaved changes to it cannot be saved any more.')).toBeInTheDocument();
    await click('Discard them');
    expect(drafts.get('resume:r1')).toBeUndefined();
    expect(screen.queryByText(/cannot be saved any more/)).toBeNull();
  });
});

describe('The page follows the draft', () => {
  it('asks for a new view when a date is left changed, and not while typing', async () => {
    getContent.mockImplementation(async () =>
      clone({ ...server, content: { ...server.content, experience: [{ company: 'Acme', start_date: '2015-03', bullets: ['one'] }] } })
    );
    viewResume.mockImplementation(async (_id, c) => {
      const html = viewOf(c as Obj).replace('<ul>', `<span data-edit="experience.0.start_date">${(c as Obj).experience?.[0]?.start_date ?? ''}</span><ul>`);
      return { html };
    });
    open();
    const doc = await frameDoc();
    expect(viewResume).toHaveBeenCalledTimes(1);
    const start = edit(doc, 'experience.0.start_date');
    act(() => start.focus());
    typeInto(doc, 'experience.0.start_date', '2015-0');
    typeInto(doc, 'experience.0.start_date', '2015-04');
    await settle();
    expect(viewResume).toHaveBeenCalledTimes(1);
    act(() => start.blur());
    await settle();
    expect(viewResume).toHaveBeenCalledTimes(2);
    expect(viewResume.mock.calls[1][1]).toMatchObject({ experience: [{ start_date: '2015-04' }] });
    // A bullet left changed asks for nothing: the page looks the same.
    const b = edit(doc, 'experience.0.bullets.0');
    act(() => b.focus());
    typeInto(doc, 'experience.0.bullets.0', 'changed');
    act(() => b.blur());
    await settle();
    expect(viewResume).toHaveBeenCalledTimes(2);
  });

  it('holds an answer for an older draft, keeps the page, and asks again at once when there is no cursor', async () => {
    open();
    const doc = await frameDoc();
    const calls: { content: Obj; resolve: (html: string) => void }[] = [];
    viewResume.mockImplementation(
      (_id, c) => new Promise((resolve) => calls.push({ content: c as Obj, resolve: (html) => resolve({ html }) }))
    );
    typeInto(doc, 'summary', 'Hello one');
    await click('Undo');
    expect(calls).toHaveLength(1);
    typeInto(doc, 'summary', 'Hello two');
    await act(async () => calls[0].resolve(viewOf({ ...calls[0].content, summary: 'OLD ANSWER' })));
    await settle();
    expect(edit(doc, 'summary').textContent).toBe('Hello two');
    expect(doc.body.textContent).not.toContain('OLD ANSWER');
    expect(calls).toHaveLength(2);
    expect(calls[1].content).toMatchObject({ summary: 'Hello two' });
    await act(async () => calls[1].resolve(viewOf(calls[1].content)));
    await settle();
    expect(edit(doc, 'summary').textContent).toBe('Hello two');
  });

  it('keeps the page when drawing again fails, says so, and Try again works', async () => {
    open();
    const doc = await frameDoc();
    typeInto(doc, 'summary', 'Typed');
    viewResume.mockRejectedValueOnce(reply(500, 'x'));
    await click('Undo');
    await settle();
    expect(screen.getByText(/The page could not be drawn again\. Your text is kept\./)).toBeInTheDocument();
    expect(screen.getByTitle('General resume')).toBeInTheDocument();
    await click('Try again');
    await settle();
    expect(screen.queryByText(/could not be drawn again/)).toBeNull();
    expect(doc.body.textContent).toContain('Hello');
  });
});

describe('The new PDF', () => {
  it('says "Updating the PDF…" while it is made, asks every 2 seconds only then, and then says it is up to date', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    saveContent.mockImplementation(async (_id, body) => {
      server = { ...server, content: clone(body.content), revision: 2 };
      return clone(server);
    });
    open();
    const doc = await frameDoc();
    typeInto(doc, 'summary', 'x');
    await click('Save');
    await settle();
    expect(screen.getByText('Updating the PDF…')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Download PDF' })).toBeDisabled();
    const before = getContent.mock.calls.length;
    await act(async () => void (await vi.advanceTimersByTimeAsync(2100)));
    expect(getContent.mock.calls.length).toBe(before + 1);
    server = { ...server, pdf_revision: 2, pages: 2 };
    await act(async () => void (await vi.advanceTimersByTimeAsync(2100)));
    await settle();
    expect(screen.getByText('The PDF is up to date: 2 pages.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Download PDF' })).toBeEnabled();
    const after = getContent.mock.calls.length;
    await act(async () => void (await vi.advanceTimersByTimeAsync(6100)));
    expect(getContent.mock.calls.length).toBe(after);
    expect(screen.getByRole('status')).toBeInTheDocument();
  });

  it('says when the PDF is longer than was asked for, and that nothing was shortened', async () => {
    saveContent.mockImplementation(async (_id, body) => {
      server = { ...server, content: clone(body.content), revision: 2, pdf_revision: 2, pages: 3 };
      return clone(server);
    });
    open();
    const doc = await frameDoc();
    typeInto(doc, 'summary', 'x');
    await click('Save');
    await settle();
    expect(screen.getByText('The PDF has 3 pages; you asked for 2. Nothing was shortened.')).toBeInTheDocument();
  });

  it('says why a new PDF could not be made, offers Make the PDF again, and Download gives the one before', async () => {
    server = stored({ revision: 2, pdf_revision: 1, render_error: 'The new PDF could not be made.' });
    open();
    await frameDoc();
    expect(screen.getByText('The new PDF could not be made.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Download PDF' })).toBeEnabled();
    expect(screen.getByText('This may be the PDF from before your last changes.')).toBeInTheDocument();
    expect(screen.queryByText('Updating the PDF…')).toBeNull();
    server = { ...server, render_error: null };
    await click('Make the PDF again');
    await settle();
    expect(renderResume).toHaveBeenCalledWith('r1');
    expect(screen.getByText('Updating the PDF…')).toBeInTheDocument();
  });

  it('says it cannot start another when the server refuses', async () => {
    server = stored({ revision: 2, pdf_revision: 1, render_error: 'The new PDF could not be made.' });
    renderResume.mockRejectedValueOnce(reply(409, 'Wait a moment.'));
    open();
    await frameDoc();
    await click('Make the PDF again');
    await settle();
    expect(screen.getByText('Wait a moment.')).toBeInTheDocument();
  });

  it('says beside Download that it lacks unsaved changes', async () => {
    open();
    const doc = await frameDoc();
    expect(screen.queryByText('The PDF does not have your unsaved changes.')).toBeNull();
    typeInto(doc, 'summary', 'x');
    expect(screen.getByText('The PDF does not have your unsaved changes.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Download PDF' }));
    expect(api.downloadResume).toHaveBeenCalledWith('r1');
  });
});

describe('The list', () => {
  it('says "Not saved yet" for a resume with a draft, and what a PDF that is behind lacks', async () => {
    getResumes.mockResolvedValue([row({ id: 'r1' }), row({ id: 'r2', pdf_behind: true }), row({ id: 'r3' })]);
    open('/app/resumes');
    await settle();
    expect(screen.queryByText('Not saved yet')).toBeNull();
    expect(screen.getAllByText('The PDF for your last changes is not finished.')).toHaveLength(1);
    act(() => {
      drafts.edit('resume:r3', { content: { summary: 'a' }, revision: 1 }, (s) => ({ ...s, now: { summary: 'b' } }));
    });
    expect(screen.getAllByText('Not saved yet')).toHaveLength(1);
  });

  it('forgets the draft of a deleted resume only after the server said it is deleted', async () => {
    getResumes.mockResolvedValue([row({ id: 'r1' })]);
    open('/app/resumes');
    await settle();
    act(() => {
      drafts.edit('resume:r1', { content: { summary: 'a' }, revision: 1 }, (s) => ({ ...s, now: { summary: 'b' } }));
    });
    act(() => chats.update('resume:r1', (c) => ({ ...c, box: 'a thought' })));
    deleteResume.mockRejectedValueOnce(new Error('Network Error'));
    fireEvent.click(screen.getByRole('button', { name: 'Delete resume' }));
    // The question is as it was.
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /^Delete$/ }));
    await settle();
    expect(drafts.get('resume:r1')).toBeDefined();
    expect(chats.chat('resume:r1').box).toBe('a thought');
    fireEvent.click(screen.getByRole('button', { name: 'Delete resume' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /^Delete$/ }));
    await settle();
    expect(deleteResume).toHaveBeenCalledTimes(2);
    expect(drafts.get('resume:r1')).toBeUndefined();
    expect(chats.chat('resume:r1').box).toBe('');
  });
});

describe('A page that is not the draft\'s cannot be typed in', () => {
  it('after a save that dropped an empty bullet, until the new page is there', async () => {
    server = stored({ content: { summary: 'Hello', experience: [{ company: 'Acme', bullets: ['one', 'two', 'three'] }] } });
    saveContent.mockImplementation(async (_id, body) => {
      const bullets = (body.content.experience?.[0]?.bullets ?? []).filter((b: string) => b.trim());
      server = { ...server, content: { ...clone(body.content), experience: [{ company: 'Acme', bullets }] }, revision: 2 };
      return clone(server);
    });
    open();
    const doc = await frameDoc();
    typeInto(doc, 'experience.0.bullets.1', '');
    let answer: (html: string) => void = () => {};
    viewResume.mockImplementation((_id, c) => new Promise((r) => (answer = (html) => r({ html })) && void c));
    await click('Save');
    await settle();
    expect(edit(doc, 'summary').hasAttribute('contenteditable')).toBe(false);
    await act(async () => answer(viewOf(server.content as Obj)));
    await settle();
    expect(edit(doc, 'summary').getAttribute('contenteditable')).toBe('plaintext-only');
  });

  it('with no draft, when the stored text changed after the page was drawn: asks again and waits', async () => {
    const { client } = open();
    const doc = await frameDoc();
    expect(edit(doc, 'summary').hasAttribute('contenteditable')).toBe(true);
    let answer: (html: string) => void = () => {};
    viewResume.mockClear();
    viewResume.mockImplementation((_id, c) => new Promise((r) => (answer = (html) => r({ html })) && void c));
    server = stored({ content: { summary: 'Other tab', experience: [{ company: 'Acme', bullets: ['one', 'two'] }] }, revision: 2 });
    await act(async () => void (await client.invalidateQueries({ queryKey: ['resume-content', 'r1'] })));
    await settle();
    expect(viewResume).toHaveBeenCalledTimes(1);
    expect(viewResume.mock.calls[0][1]).toMatchObject({ summary: 'Other tab' });
    expect(edit(doc, 'summary').hasAttribute('contenteditable')).toBe(false);
    await act(async () => answer(viewOf(server.content as Obj)));
    await settle();
    expect(edit(doc, 'summary').textContent).toBe('Other tab');
    expect(edit(doc, 'summary').hasAttribute('contenteditable')).toBe(true);
  });
});

// A view with a date, and with a heading over positions that have the same company.
function viewG(c: { experience?: { company?: string; title?: string; start_date?: string }[] }): string {
  const e = c.experience ?? [];
  const grouped = e.length > 1 && e[0].company === e[1].company;
  const co = (i: number) => `<span data-edit="experience.${i}.company"${i === 0 && grouped ? ' data-with="experience.1.company"' : ''}>${esc(e[i]?.company ?? '')}</span>`;
  const rest = e
    .map((p, i) => `<span data-edit="experience.${i}.start_date">${esc(p.start_date ?? '')}</span>${p.title ? `<span data-edit="experience.${i}.title">${esc(p.title)}</span>` : ''}`)
    .join('');
  return `<!doctype html><html><head>${CSP}</head><body>${co(0)}${grouped ? '' : co(1)}${rest}</body></html>`;
}
const two = () => ({
  summary: 'S',
  experience: [
    { company: 'Lockworks', title: 'Dev', start_date: '2015', bullets: ['a'] },
    { company: 'Towpath', title: 'Lead', start_date: '2018', bullets: ['b'] },
  ],
});

describe('A view does not change the page under a cursor that is typing', () => {
  type Call = { content: Obj; resolve: (html: string) => void };
  const slow = () => {
    const calls: Call[] = [];
    viewResume.mockImplementation((_id, c) => new Promise((resolve) => calls.push({ content: c as Obj, resolve: (html) => resolve({ html }) })));
    return calls;
  };
  const focus = (doc: Document, path: string) => act(() => edit(doc, path).focus());
  const blur = (doc: Document, path: string) => act(() => edit(doc, path).blur());

  async function openTwo() {
    server = stored({ content: two() as never });
    viewResume.mockImplementation(async (_id, c) => ({ html: viewG(c as never) }));
    open();
    const doc = await frameDoc();
    return doc;
  }

  it('a company renamed while the server groups the two: only the typed company changes', async () => {
    const doc = await openTwo();
    const calls = slow();
    focus(doc, 'experience.0.start_date');
    typeInto(doc, 'experience.0.start_date', '2016');
    blur(doc, 'experience.0.start_date');
    expect(calls).toHaveLength(1);
    focus(doc, 'experience.0.company');
    typeInto(doc, 'experience.0.company', 'Towpath');
    // The view drawn from the draft as it was before the company was typed arrives, and a later one would group.
    await act(async () => calls[0].resolve(viewG(calls[0].content as never)));
    await settle();
    expect(edit(doc, 'experience.0.company').hasAttribute('data-with')).toBe(false);
    typeInto(doc, 'experience.0.company', 'Towpathx');
    const e = (draftNow() as Obj).experience!;
    expect([e[0].company, e[1].company]).toEqual(['Towpathx', 'Towpath']);
    // Leaving owes the view: asked then, shown, and the heading groups.
    blur(doc, 'experience.0.company');
    expect(calls).toHaveLength(2);
    const grouped = { ...(calls[1].content as Obj), experience: (calls[1].content as Obj).experience!.map((p, i) => (i === 1 ? { ...p, company: 'Towpathx' } : p)) };
    await act(async () => calls[1].resolve(viewG(grouped as never)));
    await settle();
    expect(edit(doc, 'experience.0.company').hasAttribute('data-with')).toBe(true);
  });

  it('Escape in a text that became a heading under the cursor puts back every position it wrote', async () => {
    const doc = await openTwo();
    const calls = slow();
    focus(doc, 'experience.1.company');
    typeInto(doc, 'experience.1.company', 'Lockworks');
    act(() => edit(doc, 'experience.0.company').focus());
    expect(calls).toHaveLength(1);
    await act(async () => calls[0].resolve(viewG(calls[0].content as never)));
    await settle();
    expect(edit(doc, 'experience.0.company').getAttribute('data-with')).toBe('experience.1.company');
    typeInto(doc, 'experience.0.company', 'LockworksX');
    const names = () => (draftNow() as Obj).experience!.map((e) => e.company);
    expect(names()).toEqual(['LockworksX', 'LockworksX']);
    fireEvent.keyDown(edit(doc, 'experience.0.company'), { key: 'Escape' });
    expect(names()).toEqual(['Lockworks', 'Lockworks']);
  });

  it('a title emptied while the page has no place for it: nothing typed is lost, also over undo', async () => {
    const doc = await openTwo();
    const calls = slow();
    focus(doc, 'experience.0.title');
    typeInto(doc, 'experience.0.title', '');
    blur(doc, 'experience.0.title');
    focus(doc, 'experience.0.start_date');
    typeInto(doc, 'experience.0.start_date', '2016');
    blur(doc, 'experience.0.start_date');
    expect(calls).toHaveLength(1);
    // The title is empty in this view: the template prints nothing for it. The cursor goes back in.
    focus(doc, 'experience.0.title');
    await act(async () => calls[0].resolve(viewG(calls[0].content as never)));
    await settle();
    // Held: the old page, with the place for the cursor, stays.
    expect(edit(doc, 'experience.0.title')).not.toBeNull();
    typeInto(doc, 'experience.0.title', 'abc');
    fireEvent.keyDown(edit(doc, 'experience.0.title'), { key: 'z', ctrlKey: true });
    typeInto(doc, 'experience.0.title', 'd');
    const e = (draftNow() as Obj).experience!;
    expect(e[0].title).toBe('d');
    expect(edit(doc, 'experience.0.title').textContent).toBe('d');
  });

  it('keeps the stored content for when the cursor leaves, when a save dropped a blank line under it', async () => {
    server = stored({ content: { summary: 'Hello', experience: [{ company: 'Acme', bullets: ['one', 'two', 'three'] }] } });
    let finish: (v: ResumeContentResponse) => void = () => {};
    saveContent.mockImplementationOnce(
      (_id, body) =>
        new Promise((resolve) => {
          const bullets = (body.content.experience?.[0]?.bullets ?? []).filter((b: string) => b.trim());
          server = { ...server, content: { ...clone(body.content), experience: [{ company: 'Acme', bullets }] }, revision: 2 };
          finish = () => resolve(clone(server));
        })
    );
    open();
    const doc = await frameDoc();
    typeInto(doc, 'experience.0.bullets.1', '');
    await click('Save');
    act(() => edit(doc, 'experience.0.bullets.0').focus());
    viewResume.mockClear();
    await act(async () => finish(clone(server)));
    await settle();
    // The cursor is in a text: the page and the draft stay as they are.
    expect(getText(draftNow(), 'experience.0.bullets.1')).toBe('');
    expect(viewResume).not.toHaveBeenCalled();
    expect(drafts.hasUnsaved).toBe(false);
    // Into the next text: still nothing is taken, or the page would lock under the cursor.
    act(() => edit(doc, 'experience.0.bullets.2').focus());
    await settle();
    expect(viewResume).not.toHaveBeenCalled();
    act(() => edit(doc, 'experience.0.bullets.2').blur());
    await settle();
    expect(getText(draftNow(), 'experience.0.bullets.1')).toBe('three');
    expect(viewResume).toHaveBeenCalledTimes(1);
    expect(viewResume.mock.calls[0][1]).toMatchObject({ experience: [{ bullets: ['one', 'three'] }] });
  });
});

describe('Saving: the notice, a signed-out refusal, the same content', () => {
  it('does not say "did not answer" during an ordinary save', async () => {
    saveContent.mockImplementation(() => new Promise(() => {}));
    open();
    const doc = await frameDoc();
    typeInto(doc, 'summary', 'x');
    await click('Save');
    expect(screen.queryByText(/not known whether this was saved/)).toBeNull();
  });

  it('a 401 clears the unanswered save and says it was not saved', async () => {
    saveContent.mockRejectedValueOnce(reply(401, 'Not authenticated'));
    open();
    const doc = await frameDoc();
    typeInto(doc, 'summary', 'x');
    await click('Save');
    await settle();
    expect(screen.getByText(/You are signed out, so this was not saved/)).toBeInTheDocument();
    expect(screen.queryByText(/not known whether/)).toBeNull();
    expect(drafts.get('resume:r1')?.unanswered).toBeNull();
    expect(draftNow()).toMatchObject({ summary: 'x' });
  });

  it('asks the stored content again on window focus, and the same content asks for no new view', async () => {
    const { client } = open();
    await frameDoc();
    viewResume.mockClear();
    getContent.mockClear();
    document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
    await settle();
    expect(getContent).toHaveBeenCalled();
    expect(viewResume).not.toHaveBeenCalled();
    expect(screen.queryByText(/changed somewhere else/)).toBeNull();
    // A portfolio made meanwhile: the button changes.
    server = { ...server, public: true };
    await act(async () => void (await client.refetchQueries({ queryKey: ['resume-content', 'r1'] })));
    await settle();
    const doc = screen.getByTitle('General resume') as HTMLIFrameElement;
    typeInto(doc.contentDocument!, 'summary', 'y');
    expect(screen.getByRole('button', { name: 'Save and publish' })).toBeInTheDocument();
  });
});
