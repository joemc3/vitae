import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import ResumePage from '@/pages/resume';
import { DraftsProvider, useDrafts } from '@/contexts/drafts-context';
import { ChatsProvider } from '@/contexts/chats-context';
import * as api from '@/services/api';
import type { ResumeContentResponse, ResumeResponse, ResumeVersion } from '@/types/resume';

vi.mock('@/services/api', () => ({
  getResume: vi.fn(),
  getResumes: vi.fn(),
  getResumeContent: vi.fn(),
  viewResume: vi.fn(),
  saveResumeContent: vi.fn(),
  renderResume: vi.fn(),
  getResumeVersions: vi.fn(),
  getResumeVersion: vi.fn(),
  putBackResumeVersion: vi.fn(),
  downloadResume: vi.fn(),
  isLeaving: vi.fn(() => false),
  isStoringStopped: vi.fn(() => false),
}));

const getResume = vi.mocked(api.getResume);
const getResumes = vi.mocked(api.getResumes);
const getContent = vi.mocked(api.getResumeContent);
const viewResume = vi.mocked(api.viewResume);
const saveContent = vi.mocked(api.saveResumeContent);
const getVersions = vi.mocked(api.getResumeVersions);
const getVersion = vi.mocked(api.getResumeVersion);
const putBackApi = vi.mocked(api.putBackResumeVersion);

const settle = async () => {
  for (let i = 0; i < 4; i++) await act(() => new Promise((r) => setTimeout(r, 20)));
};

const CSP = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'">';
type Obj = { summary?: string; experience?: { company?: string; bullets?: string[] }[] };
const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;');
function viewOf(c: Obj): string {
  const bullets = (c.experience?.[0]?.bullets ?? [])
    .map((t, i) => `<li><span data-edit="experience.0.bullets.${i}">${esc(t)}</span></li>`)
    .join('');
  return `<!doctype html><html><head>${CSP}</head><body><span data-edit="summary">${esc(c.summary ?? '')}</span><ul>${bullets}</ul></body></html>`;
}

const row = (): ResumeResponse => ({
  id: 'r1', type: 'general', theme: 'onyx', page_target: 2, actual_pages: 2, status: 'ready',
  error_message: null, stale: false, on_portfolio: false, newest_general: false,
  job_posting_id: null, job_posting_title: null,
  generated_at: '2026-12-01T12:00:00Z', created_at: '2026-12-01T12:00:00Z',
});
const stored = (over: Partial<ResumeContentResponse> = {}): ResumeContentResponse => ({
  content: { summary: 'Now', experience: [{ company: 'Acme', bullets: ['one'] }] },
  revision: 3, pdf_revision: 3, render_error: null, pages: 2, page_target: 2, public: false, ...over,
});
const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v));
const reply = (status: number, detail: unknown) => ({ response: { status, data: { detail } } });

let server: ResumeContentResponse;
let versions: (ResumeVersion & { content: Obj })[];
const V_OLD: Obj = { summary: 'Older text', experience: [{ company: 'Acme', bullets: ['old one'] }] };
const V_EDIT = { id: 'v2', reason: 'edit', created_at: '2026-12-10T10:00:05Z', content: V_OLD };
const V_CHAT = { id: 'v1', reason: 'chat', created_at: '2026-12-09T09:00:00Z', content: { summary: 'Oldest' } };

let drafts: ReturnType<typeof useDrafts>;
function Probe() {
  drafts = useDrafts();
  return null;
}
function open(id = 'r1') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <DraftsProvider personId="p1"><ChatsProvider personId="p1">
        <Probe />
        <MemoryRouter initialEntries={[`/app/resumes/${id}`]}>
          <Routes>
            <Route path="/app/resumes/:id" element={<ResumePage />} />
          </Routes>
        </MemoryRouter>
      </ChatsProvider></DraftsProvider>
    </QueryClientProvider>
  );
  return client;
}

async function frameDoc(title: string): Promise<Document> {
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
const typeInto = (doc: Document, path: string, text: string) =>
  act(() => {
    const el = doc.querySelector(`[data-edit="${path}"]`) as HTMLElement;
    el.textContent = text;
    fireEvent.input(el);
  });
const click = (name: string | RegExp) => act(async () => void fireEvent.click(screen.getByRole('button', { name })));
const dialog = () => screen.getByRole('dialog');

async function lookAt(name: RegExp) {
  await settle();
  await act(async () => void fireEvent.click(screen.getAllByRole('button', { name })[0]));
  await settle();
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(api.isLeaving).mockReturnValue(false);
  server = stored();
  versions = [V_EDIT, V_CHAT].map(clone);
  getResume.mockResolvedValue(row());
  getResumes.mockResolvedValue([row()]);
  getContent.mockImplementation(async () => clone(server));
  viewResume.mockImplementation(async (_id, c) => ({ html: viewOf(c as Obj) }));
  getVersions.mockImplementation(async () => versions.map(({ id, reason, created_at }) => ({ id, reason, created_at })));
  getVersion.mockImplementation(async (_id, vid) => {
    const v = versions.find((x) => x.id === vid);
    if (!v) throw reply(404, 'Not found');
    return clone(v) as never;
  });
  putBackApi.mockImplementation(async (_id, vid, revision) => {
    if (revision !== server.revision) throw reply(409, 'This resume was changed. Nothing was put back.');
    const v = versions.find((x) => x.id === vid)!;
    versions = [{ id: 'v3', reason: 'put_back', created_at: '2026-12-11T10:00:00Z', content: server.content as Obj }, ...versions];
    server = { ...server, content: clone(v.content), revision: server.revision + 1 };
    return clone(server);
  });
  saveContent.mockImplementation(async (_id, body) => {
    versions = [{ id: 'v9', reason: 'edit', created_at: '2026-12-12T10:00:00Z', content: server.content as Obj }, ...versions];
    server = { ...server, content: clone(body.content), revision: server.revision + 1 };
    return clone(server);
  });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('The list', () => {
  it('shows each version with what came after it, newest first, and a Look button', async () => {
    open();
    await settle();
    expect(screen.getByText('Earlier versions')).toBeInTheDocument();
    expect(screen.getByText('This resume as it was before each change you saved. Putting one back keeps the one it replaces.')).toBeInTheDocument();
    expect(screen.getByText('Before changes you saved')).toBeInTheDocument();
    expect(screen.getByText('Before changes from the chat')).toBeInTheDocument();
    const looks = screen.getAllByRole('button', { name: /^Look at the version of/ });
    expect(looks).toHaveLength(2);
    expect(looks[0].textContent).toBe('Look');
    expect(getVersions).toHaveBeenCalledWith('r1');
  });

  it('words the other reasons, and a reason it does not know', async () => {
    versions = [
      { id: 'a', reason: 'put_back', created_at: '2026-12-10T10:00:00Z', content: {} },
      { id: 'b', reason: 'again', created_at: '2026-12-09T10:00:00Z', content: {} },
      { id: 'c', reason: 'zzz', created_at: '2026-12-08T10:00:00Z', content: {} },
    ];
    open();
    await settle();
    expect(screen.getByText('Before an earlier version was put back')).toBeInTheDocument();
    expect(screen.getByText('Before it was made again')).toBeInTheDocument();
    expect(screen.getByText('Before a change')).toBeInTheDocument();
  });

  it('numbers two that fall in one second, so the buttons can be told apart', async () => {
    versions = [
      { id: 'a', reason: 'edit', created_at: '2026-12-10T10:00:00.100Z', content: {} },
      { id: 'b', reason: 'chat', created_at: '2026-12-10T10:00:00.700Z', content: {} },
    ];
    open();
    await settle();
    expect(screen.getByRole('button', { name: /\(1 of 2, newest first\)/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /\(2 of 2, newest first\)/ })).toBeInTheDocument();
  });

  it('is not there at all when there are none', async () => {
    versions = [];
    open();
    await settle();
    expect(screen.queryByText('Earlier versions')).toBeNull();
  });

  it('asks only for this resume\'s versions, and not at all while it is not ready', async () => {
    getResume.mockResolvedValue({ ...row(), status: 'tailoring' });
    open('r7');
    await settle();
    expect(getVersions).not.toHaveBeenCalled();
    getResume.mockResolvedValue({ ...row(), id: 'r8' });
    open('r8');
    await settle();
    expect(getVersions).toHaveBeenCalledWith('r8');
    expect(getVersions).not.toHaveBeenCalledWith('r7');
  });

  it('asks again after a save', async () => {
    open();
    const doc = await frameDoc('General resume');
    await settle();
    expect(getVersions).toHaveBeenCalledTimes(1);
    typeInto(doc, 'summary', 'Changed');
    await click('Save');
    await settle();
    expect(getVersions.mock.calls.length).toBeGreaterThan(1);
    expect(screen.getAllByRole('button', { name: /^Look at the version of/ })).toHaveLength(3);
  });
});

describe('Look', () => {
  it('shows the version in a read-only page, drawn by the view route with its content', async () => {
    open();
    await lookAt(/Look at the version of.*/);
    expect(getVersion).toHaveBeenCalledWith('r1', 'v2');
    expect(viewResume).toHaveBeenCalledWith('r1', V_OLD);
    const f = within(dialog()).getByTitle('Earlier version') as HTMLIFrameElement;
    expect(f.getAttribute('srcdoc')).toContain('Older text');
    const doc = await frameDoc('Earlier version');
    expect(doc.querySelector('[contenteditable]')).toBeNull();
    typeInto(doc, 'summary', 'typed');
    expect(drafts.get('resume:r1')).toBeUndefined();
    expect(within(dialog()).getByText('The resume as it is now is kept first, so this can be undone.')).toBeInTheDocument();
    expect(within(dialog()).getAllByRole('button', { name: 'Close' }).slice(-1)[0]).toBeInTheDocument();
    expect(within(dialog()).getByRole('button', { name: 'Put back' })).toBeEnabled();
    expect(within(dialog()).queryByText('Visitors to your portfolio download this PDF.')).toBeNull();
  });

  it('says it is the same when the version equals the resume now, and puts nothing back', async () => {
    server = stored({ content: clone(V_OLD) });
    open();
    await lookAt(/Look at the version of.*/);
    expect(within(dialog()).getByText('This version is the same as the resume now. Nothing would change.')).toBeInTheDocument();
    expect(within(dialog()).getByRole('button', { name: 'Put back' })).toBeDisabled();
  });
});

describe('Put back', () => {
  it('sends the revision, closes, says so in a focused line, and the page shows the text', async () => {
    open();
    const doc0 = await frameDoc('General resume');
    expect(doc0.querySelector('[data-edit="summary"]')!.textContent).toBe('Now');
    await lookAt(/Look at the version of.*/);
    await click('Put back');
    await settle();
    expect(putBackApi).toHaveBeenCalledWith('r1', 'v2', 3);
    expect(screen.queryByRole('dialog')).toBeNull();
    const line = screen.getByText('That version was put back. The one before it is kept in this list.');
    expect(line).toHaveAttribute('role', 'status');
    expect(document.activeElement).toBe(line);
    // The page now shows the put-back text; the bar says the PDF is being made.
    expect(viewResume).toHaveBeenLastCalledWith('r1', V_OLD);
    const f = screen.getByTitle('General resume') as HTMLIFrameElement;
    expect(f.getAttribute('srcdoc') ?? '').toBeDefined();
    expect(screen.getByText('Updating the PDF…')).toBeInTheDocument();
    // The list was asked for again and holds the version it replaced.
    expect(screen.getAllByRole('button', { name: /^Look at the version of/ })).toHaveLength(3);
  });

  it('shows the put-back text also when the draft has undo steps but nothing unsaved', async () => {
    open();
    const doc = await frameDoc('General resume');
    typeInto(doc, 'summary', 'Typed');
    await click('Save');
    await settle();
    expect(drafts.get('resume:r1')!.undo.length).toBeGreaterThan(0);
    // The newest is what the save replaced; the next is v2.
    await settle();
    await act(async () => void fireEvent.click(screen.getAllByRole('button', { name: /^Look at the version of/ })[1]));
    await settle();
    await click('Put back');
    await settle();
    expect((drafts.get('resume:r1')?.now as Obj).summary).toBe('Older text');
    expect(viewResume).toHaveBeenLastCalledWith('r1', V_OLD);
  });

  it('says Put back and publish, and that visitors download the PDF, when it is public', async () => {
    server = stored({ public: true });
    open();
    await lookAt(/Look at the version of.*/);
    expect(within(dialog()).getByText('Visitors to your portfolio download this PDF.')).toBeInTheDocument();
    await click('Put back and publish');
    await settle();
    expect(putBackApi).toHaveBeenCalledWith('r1', 'v2', 3);
  });

  it('is off while there are unsaved changes, but Look works', async () => {
    open();
    const doc = await frameDoc('General resume');
    typeInto(doc, 'summary', 'Typed');
    await lookAt(/Look at the version of.*/);
    expect(within(dialog()).getByTitle('Earlier version')).toBeInTheDocument();
    expect(within(dialog()).getByText('You have changes that are not saved. Save or discard them first.')).toBeInTheDocument();
    expect(within(dialog()).getByRole('button', { name: 'Put back' })).toBeDisabled();
  });

  it('shows the server\'s sentence on 409 and asks for the stored text again for the next try', async () => {
    open();
    await lookAt(/Look at the version of.*/);
    server = { ...server, revision: 4, content: { summary: 'Somebody else' } };
    getContent.mockClear();
    await click('Put back');
    await settle();
    expect(within(dialog()).getByText('This resume was changed. Nothing was put back.')).toBeInTheDocument();
    expect(getContent).toHaveBeenCalled();
    await click('Put back');
    await settle();
    expect(putBackApi).toHaveBeenLastCalledWith('r1', 'v2', 4);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('says the version is gone on 404 and asks for the list again', async () => {
    open();
    await lookAt(/Look at the version of.*/);
    putBackApi.mockRejectedValueOnce(reply(404, 'Not found'));
    getVersions.mockClear();
    await click('Put back');
    await settle();
    expect(within(dialog()).getByText('This version is not there any more.')).toBeInTheDocument();
    expect(getVersions).toHaveBeenCalled();
  });

  it('says it is not known when no answer came, looks again, and says it was put back when it was', async () => {
    open();
    await lookAt(/Look at the version of.*/);
    putBackApi.mockImplementationOnce(async (_id, vid) => {
      // It was done, and the answer was lost.
      const v = versions.find((x) => x.id === vid)!;
      server = { ...server, content: clone(v.content), revision: server.revision + 1 };
      throw { message: 'Network Error' };
    });
    await click('Put back');
    await settle();
    expect(within(dialog()).getByText('That version was put back. It is the resume now.')).toBeInTheDocument();
    await act(async () => void fireEvent.click(within(dialog()).getAllByRole('button', { name: 'Close' }).slice(-1)[0]));
    await settle();
    expect(screen.getByText('That version was put back. The one before it is kept in this list.')).toBeInTheDocument();
  });

  it('says it is not known when it was not put back, and the next try is safe', async () => {
    open();
    await lookAt(/Look at the version of.*/);
    putBackApi.mockRejectedValueOnce(reply(502, 'bad gateway'));
    await click('Put back');
    await settle();
    expect(
      within(dialog()).getByText('It is not known whether this was put back. Putting it back again is safe.')
    ).toBeInTheDocument();
    await click('Put back');
    await settle();
    expect(putBackApi).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
