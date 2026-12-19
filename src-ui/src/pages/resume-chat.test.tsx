// The conversation beside a resume: asking, the change in the page as one step, the tint, Undo,
// what the next request carries, Stop and errors, a view that is awaited, saving with a reason.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import ResumePage from '@/pages/resume';
import { DraftsProvider, useDrafts } from '@/contexts/drafts-context';
import { ChatsProvider, useChats } from '@/contexts/chats-context';
import { cleaned } from '@/components/page-editor/draft';
import { RESUME_SHAPE } from '@/components/page-editor/resume-shape';
import * as api from '@/services/api';
import type { ResumeContentResponse, ResumeResponse } from '@/types/resume';

vi.mock('@/services/api', () => ({
  getResume: vi.fn(),
  getResumes: vi.fn(),
  getResumeContent: vi.fn(),
  viewResume: vi.fn(),
  saveResumeContent: vi.fn(),
  renderResume: vi.fn(),
  downloadResume: vi.fn(),
  deleteResume: vi.fn(),
  refineResume: vi.fn(),
  isLeaving: vi.fn(() => false),
}));
vi.mock('@/hooks/use-job-postings', () => ({ useJobPostings: () => ({ data: [] }) }));
const settings = vi.hoisted(() => ({ statuses: [] as { provider: string; is_set: boolean; selected_model: string | null }[] }));
vi.mock('@/hooks/use-settings', () => ({ useApiKeyStatuses: () => ({ data: settings.statuses, isLoading: false }) }));

const getResume = vi.mocked(api.getResume);
const getContent = vi.mocked(api.getResumeContent);
const viewResume = vi.mocked(api.viewResume);
const saveContent = vi.mocked(api.saveResumeContent);
const refineResume = vi.mocked(api.refineResume);

const CSP = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'">';
type Pos = { company?: string; title?: string; bullets?: string[]; employer_group?: string };
type Obj = { summary?: string; experience?: Pos[]; awards?: { title?: string }[] };
const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;');
function viewOf(c: Obj): string {
  const exp = (c.experience ?? [])
    .map((p, i) => {
      const bullets = (p.bullets ?? []).map((t, j) => `<li><span data-edit="experience.${i}.bullets.${j}">${esc(t)}</span></li>`).join('');
      return `<div data-company="${i}"><div data-item="experience.${i}"><span data-edit="experience.${i}.company">${esc(p.company ?? '')}</span><span data-edit="experience.${i}.title">${esc(p.title ?? '')}</span><ul>${bullets}</ul></div></div>`;
    })
    .join('');
  const awards = c.awards
    ? `<div data-item="awards">${c.awards.map((a, i) => `<div data-item="awards.${i}"><span data-edit="awards.${i}.title">${esc(a.title ?? '')}</span></div>`).join('')}</div>`
    : '<div data-add="awards"></div>';
  return `<!doctype html><html><head>${CSP}</head><body><span data-edit="summary">${esc(c.summary ?? '')}</span>${exp}${awards}</body></html>`;
}

const row = (): ResumeResponse => ({
  id: 'r1', type: 'general', theme: 'onyx', page_target: 2, actual_pages: 2, status: 'ready',
  error_message: null, stale: false, on_portfolio: false, newest_general: false,
  job_posting_id: null, job_posting_title: null,
  generated_at: '2026-12-01T12:00:00Z', created_at: '2026-12-01T12:00:00Z',
});
const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v));
let server: ResumeContentResponse;
const base = (): ResumeContentResponse => ({
  content: { summary: 'Hello', experience: [{ company: 'Acme', title: 'Dev', bullets: ['one', 'two'] }] },
  revision: 1, pdf_revision: 1, render_error: null, pages: 2, page_target: 2, public: false,
});

let drafts: ReturnType<typeof useDrafts>;
let chats: ReturnType<typeof useChats>;
function Probe() {
  drafts = useDrafts();
  chats = useChats();
  return null;
}

let manual = false;
let questions: { content: Obj; resolve: () => void }[] = [];
const settle = async () => {
  for (let i = 0; i < 4; i++) await act(() => new Promise((r) => setTimeout(r, 20)));
};

function open(person = 'p1') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <DraftsProvider key={person} personId={person}>
        <ChatsProvider personId={person}>
          <Probe />
          <MemoryRouter initialEntries={['/app/resumes/r1']}>
            <Link to="/other">leave</Link>
            <Routes>
              <Route path="/app/resumes/:id" element={<ResumePage />} />
              <Route path="/other" element={<p>elsewhere</p>} />
            </Routes>
          </MemoryRouter>
        </ChatsProvider>
      </DraftsProvider>
    </QueryClientProvider>
  );
}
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
const draftNow = () => drafts.get('resume:r1')?.now as Obj | undefined;
const box = () => screen.getByLabelText('Your message') as HTMLTextAreaElement;
const type = (text: string) => fireEvent.change(box(), { target: { value: text } });
const enter = (init: KeyboardEventInit = {}) => fireEvent.keyDown(box(), { key: 'Enter', ...init });
const lastCall = () => refineResume.mock.calls[refineResume.mock.calls.length - 1] as unknown as [
  string,
  { provider: string; message: string; content: Obj; turns: { you: string; answer: string; undone: boolean }[]; before: unknown },
  (event: string, payload: Record<string, unknown>) => void,
  (message: string) => void,
];
const emit = (event: string, payload: Record<string, unknown>) => act(() => lastCall()[2](event, payload));
const fail = (message: string) => act(() => lastCall()[3](message));
const ask = (text: string) => {
  type(text);
  enter();
};
const change = async (sections: Record<string, unknown>, note = 'Done it.', check: string[] = []) => {
  emit('change', { sections, note, check });
  await settle();
};
const chatText = () => screen.getByRole('log').textContent ?? '';
const caretAt = (doc: Document, el: HTMLElement, at: number) => {
  const r = doc.createRange();
  r.setStart(el.firstChild ?? el, el.firstChild ? at : 0);
  r.collapse(true);
  const sel = doc.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(r);
};
const key = (el: Element, k: string, init: KeyboardEventInit = {}) => act(() => void fireEvent.keyDown(el, { key: k, ...init }));

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(api.isLeaving).mockReturnValue(false);
  settings.statuses = [{ provider: 'anthropic', is_set: true, selected_model: 'claude-sonnet-5-5' }];
  manual = false;
  questions = [];
  server = base();
  getResume.mockResolvedValue(row());
  getContent.mockImplementation(async () => clone(server));
  viewResume.mockImplementation((_id, c) => {
    if (!manual) return Promise.resolve({ html: viewOf(c as Obj) });
    return new Promise((resolve) => questions.push({ content: clone(c as Obj), resolve: () => resolve({ html: viewOf(c as Obj) }) }));
  });
  saveContent.mockImplementation(async (_id, body) => {
    server = { ...server, content: cleaned(RESUME_SHAPE, body.content) as ResumeContentResponse['content'], revision: server.revision + 1 };
    return clone(server);
  });
  refineResume.mockReturnValue(() => {});
});
afterEach(() => cleanup());

describe('Asking', () => {
  it('sends the message with the page as it is, shows it as the last one while it runs, and freezes the page', async () => {
    open();
    const doc = await frameDoc();
    expect(screen.getByText('Say what should be different. Nothing is stored until you save.')).toBeInTheDocument();
    ask('  Make it shorter  ');
    const [id, body] = lastCall();
    expect(id).toBe('r1');
    expect(body).toEqual({ provider: 'anthropic', message: 'Make it shorter', content: server.content, turns: [], before: null });
    expect(box().value).toBe('');
    expect(within(screen.getByTestId('chat-pending')).getByText('Make it shorter')).toBeInTheDocument();
    expect(screen.getByText('Working…')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Stop' })).toBeInTheDocument();
    // The page is frozen: not editable, a little dimmed, and said so.
    expect(screen.getByTitle('General resume')).toHaveAttribute('aria-busy', 'true');
    expect(edit(doc, 'summary').getAttribute('contenteditable')).toBe('false');
  });

  it('puts the three examples into the box and does not send them', async () => {
    open();
    await frameDoc();
    fireEvent.click(screen.getByRole('button', { name: 'Fit it on one page' }));
    expect(box().value).toBe('Fit it on one page');
    expect(refineResume).not.toHaveBeenCalled();
  });

  it('sends on Enter, not on Shift+Enter, and not while an input method is in the middle of a word', async () => {
    open();
    await frameDoc();
    type('abc');
    enter({ shiftKey: true });
    fireEvent.keyDown(box(), { key: 'Enter', keyCode: 229 });
    expect(refineResume).not.toHaveBeenCalled();
    enter();
    expect(refineResume).toHaveBeenCalledTimes(1);
  });

  it('sends nothing while a save runs, and says why', async () => {
    saveContent.mockImplementation(() => new Promise(() => {}));
    open();
    const doc = await frameDoc();
    act(() => edit(doc, 'summary').focus());
    act(() => {
      edit(doc, 'summary').textContent = 'Hello again';
      fireEvent.input(edit(doc, 'summary'));
    });
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Save' })));
    type('Shorter');
    enter();
    expect(refineResume).not.toHaveBeenCalled();
    expect(screen.getByText('A save is running. Send your message when it is done.')).toBeInTheDocument();
  });

  it('is limited to 4,000 characters, with a count from 3,600', async () => {
    open();
    await frameDoc();
    type('x'.repeat(3700));
    expect(screen.getByText('3,700 of 4,000 characters')).toBeInTheDocument();
    type('x'.repeat(4001));
    enter();
    expect(refineResume).not.toHaveBeenCalled();
    expect(screen.getByText('The message is longer than 4,000 characters.')).toBeInTheDocument();
  });
});

describe('The change', () => {
  it('is one step in the draft, tinted in the page, with the note under the message', async () => {
    open();
    const doc = await frameDoc();
    ask('Shorten the summary');
    await change({ summary: 'Short.', experience: [{ company: 'Acme', title: 'Dev', bullets: ['one'] }] }, 'Shortened the summary.');
    expect(draftNow()?.summary).toBe('Short.');
    expect(drafts.get('resume:r1')?.undo).toHaveLength(1);
    expect(chatText()).toContain('Shortened the summary.');
    expect(chatText()).toContain('Removed: 1 bullet: Dev, Acme');
    expect(edit(doc, 'summary').textContent).toBe('Short.');
    expect(edit(doc, 'summary')).toHaveAttribute('data-tint');
    expect(edit(doc, 'experience.0.bullets.0')).not.toHaveAttribute('data-tint');
    // The box takes the next message again, and the page is not frozen.
    expect(screen.getByTitle('General resume')).not.toHaveAttribute('aria-busy');
    expect(screen.getByRole('button', { name: 'Send' })).toBeInTheDocument();
  });

  it('is told apart by name, not by colour alone', async () => {
    open();
    await frameDoc();
    ask('Shorten the summary');
    await change({ summary: 'Short.' }, 'Shortened.');
    const turn = screen.getByTestId('chat-turn');
    expect(within(turn).getByText('You')).toBeInTheDocument();
    expect(within(turn).getByText('Answer')).toBeInTheDocument();
  });

  it('ends its tint at the next action: typing in the page', async () => {
    open();
    const doc = await frameDoc();
    ask('Shorten');
    await change({ summary: 'Short.' });
    expect(edit(doc, 'summary')).toHaveAttribute('data-tint');
    act(() => edit(doc, 'experience.0.title').focus());
    act(() => {
      edit(doc, 'experience.0.title').textContent = 'Developer';
      fireEvent.input(edit(doc, 'experience.0.title'));
    });
    await settle();
    expect(edit(doc, 'summary')).not.toHaveAttribute('data-tint');
  });

  it('never puts the tint into the draft or what is copied', async () => {
    open();
    const doc = await frameDoc();
    ask('Shorten');
    await change({ summary: 'Short.' });
    expect(JSON.stringify(draftNow())).not.toContain('tint');
    expect(edit(doc, 'summary').textContent).toBe('Short.');
  });

  it('names what the model made up, visibly', async () => {
    open();
    await frameDoc();
    ask('Add a degree');
    await change({ summary: 'With a PhD.' }, 'Added it.', ['PhD']);
    expect(screen.getByText(/Check this, it is neither in your profile nor in what you wrote: PhD/)).toBeInTheDocument();
  });

  it('is a question when nothing comes back: an answer, no change, no Undo', async () => {
    open();
    await frameDoc();
    ask('What is in my summary?');
    await change({}, 'It says Hello.');
    expect(chatText()).toContain('It says Hello.');
    expect(screen.queryByRole('button', { name: 'Show it' })).toBeNull();
    expect(drafts.get('resume:r1')).toBeUndefined();
  });

  it('Undo under the answer takes all of it back in one step, and says Undone', async () => {
    open();
    const doc = await frameDoc();
    ask('Shorten');
    await change({ summary: 'Short.', experience: [{ company: 'Acme', title: 'Dev', bullets: ['one'] }] });
    const under = within(screen.getByTestId('chat-turn'));
    await act(async () => void fireEvent.click(under.getByRole('button', { name: 'Undo' })));
    await settle();
    expect(draftNow()).toEqual(server.content);
    expect(edit(doc, 'summary').textContent).toBe('Hello');
    expect(chatText()).toContain('Undone');
    expect(screen.queryByTestId('chat-turn')!.querySelector('button')).toBeNull();
  });

  it('leaves the focus in the box: nothing goes into the page after Undo or a change', async () => {
    open();
    const doc = await frameDoc();
    box().focus();
    ask('Shorten');
    await change({ summary: 'Short.' });
    expect(document.activeElement).toBe(box());
    await act(async () => void fireEvent.click(within(screen.getByTestId('chat-turn')).getByRole('button', { name: 'Undo' })));
    await settle();
    box().focus();
    expect(doc.activeElement).not.toBe(edit(doc, 'summary'));
    expect(document.activeElement).toBe(box());
  });

  it('is refused when the draft is not what was asked about, and the message goes back', async () => {
    open();
    await frameDoc();
    ask('Shorten');
    act(() => void drafts.edit('resume:r1', { content: server.content, revision: 1 }, (s) => ({ ...s, now: { ...(s.now as Obj), summary: 'Elsewhere' } })));
    await change({ summary: 'Short.' });
    expect(within(screen.getByTestId('chat-panel')).getByRole('alert')).toHaveTextContent('This resume was changed meanwhile, so the answer was not put in. Ask again.');
    expect(draftNow()?.summary).toBe('Elsewhere');
    expect(box().value).toBe('Shorten');
    expect(chats.chat('resume:r1').turns).toHaveLength(0);
  });

  it('is refused when a section does not fit, and nothing changes', async () => {
    open();
    await frameDoc();
    ask('Shorten');
    await change({ summary: 5 });
    expect(within(screen.getByTestId('chat-panel')).getByRole('alert')).toHaveTextContent('The answer could not be read. Nothing was changed.');
    expect(drafts.get('resume:r1')).toBeUndefined();
    expect(box().value).toBe('Shorten');
  });

  it('arrives while the view for an earlier step is awaited, and both stay', async () => {
    manual = true;
    open();
    await settle();
    await answerAll();
    const doc = await frameDoc();
    act(() => edit(doc, 'experience.0.bullets.0').focus());
    caretAt(doc, edit(doc, 'experience.0.bullets.0'), 3);
    // Enter in a bullet adds a line: the new page is awaited.
    key(edit(doc, 'experience.0.bullets.0'), 'Enter');
    await settle();
    expect(draftNow()?.experience?.[0].bullets).toHaveLength(3);
    ask('Shorten');
    await change({ summary: 'Short.' });
    expect(draftNow()?.summary).toBe('Short.');
    expect(draftNow()?.experience?.[0].bullets).toHaveLength(3);
    expect(chats.chat('resume:r1').turns).toHaveLength(1);
    await answerAll();
    expect(edit(doc, 'summary').textContent).toBe('Short.');
  });

  it('does not take what is typed in the box while a view is awaited, or the focus', async () => {
    manual = true;
    open();
    await settle();
    await answerAll();
    const doc = await frameDoc();
    act(() => edit(doc, 'experience.0.bullets.0').focus());
    caretAt(doc, edit(doc, 'experience.0.bullets.0'), 3);
    key(edit(doc, 'experience.0.bullets.0'), 'Enter');
    await settle();
    // The person goes on to the box and types.
    box().focus();
    type('No, only the second');
    await answerAll();
    expect(box().value).toBe('No, only the second');
    expect(document.activeElement).toBe(box());
    expect(draftNow()?.experience?.[0].bullets).toEqual(['one', '', 'two']);
  });
});

async function answerAll() {
  for (let guard = 0; guard < 6 && questions.some((q) => q.resolve); guard++) {
    const pending = questions.splice(0);
    await act(async () => pending.forEach((q) => q.resolve()));
    await settle();
  }
}

describe('The next request', () => {
  it('carries the turns and the sections as they were before the newest change', async () => {
    open();
    await frameDoc();
    ask('Shorten the summary');
    await change({ summary: 'Short.' }, 'Shortened.');
    ask('No, only the second bullet');
    const body = lastCall()[1];
    expect(body.turns).toEqual([{ you: 'Shorten the summary', answer: 'Shortened.', undone: false }]);
    expect(body.before).toEqual({ summary: 'Hello' });
    expect(body.content.summary).toBe('Short.');
  });

  it('says a change was undone, and sends no old sections for it', async () => {
    open();
    await frameDoc();
    ask('Shorten');
    await change({ summary: 'Short.' }, 'Shortened.');
    await act(async () => void fireEvent.click(within(screen.getByTestId('chat-turn')).getByRole('button', { name: 'Undo' })));
    await settle();
    ask('Again, but shorter');
    expect(lastCall()[1].turns).toEqual([{ you: 'Shorten', answer: 'Shortened.', undone: true }]);
    expect(lastCall()[1].before).toBeNull();
  });

  it('is about the page as it is, typed text included', async () => {
    open();
    const doc = await frameDoc();
    act(() => edit(doc, 'summary').focus());
    act(() => {
      edit(doc, 'summary').textContent = 'Typed';
      fireEvent.input(edit(doc, 'summary'));
    });
    ask('Shorten');
    expect(lastCall()[1].content.summary).toBe('Typed');
  });
});

describe('Stop, errors, and leaving', () => {
  it('Stop gives the message back to the box and makes no turn', async () => {
    const abort = vi.fn();
    refineResume.mockReturnValue(abort);
    open();
    await frameDoc();
    ask('Shorten');
    type('and one more thing');
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(abort).toHaveBeenCalled();
    // Put before what is there, on a line of its own.
    expect(box().value).toBe('Shorten\nand one more thing');
    expect(chats.chat('resume:r1').turns).toHaveLength(0);
    expect(screen.getByTitle('General resume')).not.toHaveAttribute('aria-busy');
  });

  it('an error shows above the box, gives the text back, and goes at the next typing', async () => {
    open();
    await frameDoc();
    ask('Shorten');
    emit('error', { message: 'The model could not be reached. Nothing was changed.' });
    await settle();
    expect(within(screen.getByTestId('chat-panel')).getByRole('alert')).toHaveTextContent('The model could not be reached. Nothing was changed.');
    expect(box().value).toBe('Shorten');
    type('Shorten it');
    expect(within(screen.getByTestId('chat-panel')).queryByRole('alert')).toBeNull();
  });

  it('a model removed meanwhile: the server\'s sentence, with the way to Settings', async () => {
    open();
    await frameDoc();
    ask('Shorten');
    fail('No AI model is set up. Add a key and choose a model in Settings.');
    await settle();
    expect(within(within(screen.getByTestId('chat-panel')).getByRole('alert')).getByRole('link', { name: 'Settings' })).toHaveAttribute('href', '/app/settings');
  });

  it('leaving the page ends the request and gives the message back', async () => {
    const abort = vi.fn();
    refineResume.mockReturnValue(abort);
    open();
    await frameDoc();
    ask('Shorten');
    await act(async () => void fireEvent.click(screen.getByText('leave')));
    expect(abort).toHaveBeenCalled();
    expect(chats.chat('resume:r1').box).toBe('Shorten');
  });
});

describe('Saving and discarding', () => {
  it('saves with the reason chat when a change from the conversation is in it, and edit otherwise', async () => {
    open();
    const doc = await frameDoc();
    ask('Shorten');
    await change({ summary: 'Short.' });
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Save' })));
    await settle();
    expect(saveContent.mock.calls[0][1].reason).toBe('chat');
    expect(chats.chat('resume:r1').turns[0].saved).toBe(true);
    act(() => edit(doc, 'experience.0.title').focus());
    act(() => {
      edit(doc, 'experience.0.title').textContent = 'Lead';
      fireEvent.input(edit(doc, 'experience.0.title'));
    });
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Save' })));
    await settle();
    expect(saveContent.mock.calls[1][1].reason).toBe('edit');
  });

  it('saves as edit when the change was undone', async () => {
    open();
    const doc = await frameDoc();
    ask('Shorten');
    await change({ summary: 'Short.' });
    await act(async () => void fireEvent.click(within(screen.getByTestId('chat-turn')).getByRole('button', { name: 'Undo' })));
    await settle();
    act(() => edit(doc, 'experience.0.title').focus());
    act(() => {
      edit(doc, 'experience.0.title').textContent = 'Lead';
      fireEvent.input(edit(doc, 'experience.0.title'));
    });
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Save' })));
    await settle();
    expect(saveContent.mock.calls[0][1].reason).toBe('edit');
  });

  it('Discard asks, says the conversation stays, and keeps it with the change marked undone', async () => {
    open();
    await frameDoc();
    ask('Shorten');
    await change({ summary: 'Short.' });
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Discard' })));
    expect(screen.getByText('Your changes since the last save are thrown away. The conversation stays.')).toBeInTheDocument();
    await act(async () => void fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Discard' })));
    await settle();
    expect(drafts.get('resume:r1')).toBeUndefined();
    expect(chatText()).toContain('Shorten');
    expect(chatText()).toContain('Undone');
  });

  it('is off while an answer is awaited: Undo, Redo, Save, Discard, the strip, and typing in the page', async () => {
    open();
    const doc = await frameDoc();
    act(() => edit(doc, 'summary').focus());
    act(() => {
      edit(doc, 'summary').textContent = 'Typed';
      fireEvent.input(edit(doc, 'summary'));
    });
    ask('Shorten');
    for (const name of ['Undo', 'Redo', 'Discard', 'Save']) {
      expect(screen.getByRole('button', { name })).toHaveAttribute('aria-disabled', 'true');
    }
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Save' })));
    expect(saveContent).not.toHaveBeenCalled();
    // Nothing typed reaches the page.
    const before = JSON.stringify(draftNow());
    key(edit(doc, 'summary'), 'a');
    fireEvent.input(edit(doc, 'summary'));
    expect(JSON.stringify(draftNow())).toBe(before);
    expect(edit(doc, 'summary').getAttribute('contenteditable')).toBe('false');
  });
});

describe('After a reload', () => {
  it('the conversation and the draft are there', async () => {
    open();
    await frameDoc();
    ask('Shorten');
    await change({ summary: 'Short.' }, 'Shortened.');
    type('half a thought');
    cleanup();
    open();
    await frameDoc();
    expect(chatText()).toContain('Shortened.');
    expect(box().value).toBe('half a thought');
    expect(draftNow()?.summary).toBe('Short.');
    // The step it began from is not known any more, so no Undo; the turn keeps what it said.
    expect(within(screen.getByTestId('chat-turn')).queryByRole('button', { name: 'Undo' })).toBeNull();
  });

  it('another person does not see it, and it is gone from the storage', async () => {
    open('p1');
    await frameDoc();
    ask('Shorten');
    await change({ summary: 'Short.' });
    cleanup();
    open('p2');
    await frameDoc();
    expect(screen.queryByTestId('chat-turn')).toBeNull();
    expect(Object.keys(sessionStorage).filter((k) => k.startsWith('vitae.chat.p1'))).toEqual([]);
  });

  it('forgets a conversation of a resume that is gone', async () => {
    open();
    await frameDoc();
    ask('Shorten');
    await change({ summary: 'Short.' });
    cleanup();
    getResume.mockRejectedValue({ response: { status: 404, data: { detail: 'Resume not found' } } });
    open();
    await settle();
    expect(chats.chat('resume:r1').turns).toHaveLength(0);
  });
});

describe('Models', () => {
  it('says where to set one up when there is none, and has no box', async () => {
    settings.statuses = [];
    open();
    await frameDoc();
    expect(screen.getByText(/No AI model is set up\. Add a key and choose a model in/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Settings' })).toHaveAttribute('href', '/app/settings');
    expect(screen.queryByLabelText('Your message')).toBeNull();
  });

  it('waits for a choice when two are set up, and sends with the chosen one', async () => {
    settings.statuses = [
      { provider: 'anthropic', is_set: true, selected_model: 'claude-sonnet-5-5' },
      { provider: 'openrouter', is_set: true, selected_model: 'anthropic/claude-3.5-sonnet' },
    ];
    open();
    await frameDoc();
    type('Shorten');
    enter();
    expect(refineResume).not.toHaveBeenCalled();
    expect(screen.getByText('Choose a model first.')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Model'), { target: { value: 'openrouter' } });
    enter();
    expect(lastCall()[1].provider).toBe('openrouter');
  });
});

describe('Corrections', () => {
  const typeInPage = (doc: Document, path: string, text: string) => {
    act(() => edit(doc, path).focus());
    act(() => {
      edit(doc, path).textContent = text;
      fireEvent.input(edit(doc, path));
    });
  };

  it('a reload while an answer is awaited brings the message back into the box', async () => {
    open();
    await frameDoc();
    ask('Shorten the summary');
    expect(chats.chat('resume:r1').asking).toBe('Shorten the summary');
    cleanup();
    open();
    await frameDoc();
    expect(box().value).toBe('Shorten the summary');
    expect(screen.queryByTestId('chat-pending')).toBeNull();
  });

  it('after a Save the change can still be undone, and the next request knows it was', async () => {
    open();
    await frameDoc();
    ask('Shorten');
    await change({ summary: 'Short.' }, 'Shortened.');
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Save' })));
    await settle();
    expect(chats.chat('resume:r1').turns[0].saved).toBe(true);
    const under = within(screen.getByTestId('chat-turn'));
    await act(async () => void fireEvent.click(under.getByRole('button', { name: 'Undo' })));
    await settle();
    expect(draftNow()?.summary).toBe('Hello');
    ask('Again');
    expect(lastCall()[1].turns).toEqual([{ you: 'Shorten', answer: 'Shortened.', undone: true }]);
    expect(lastCall()[1].before).toBeNull();
  });

  it('a saved change that was undone is saved no more after the next Save, and a Discard puts a saved one back', async () => {
    open();
    const doc = await frameDoc();
    ask('Shorten');
    await change({ summary: 'Short.' });
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Save' })));
    await settle();
    await act(async () => void fireEvent.click(within(screen.getByTestId('chat-turn')).getByRole('button', { name: 'Undo' })));
    await settle();
    expect(chats.chat('resume:r1').turns[0]).toMatchObject({ saved: true, undone: true });
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Save' })));
    await settle();
    expect(chats.chat('resume:r1').turns[0]).toMatchObject({ saved: false, undone: true });
    void doc;
  });

  it('Discard after a Save leaves a saved change there, and a later draft says nothing about it', async () => {
    open();
    const doc = await frameDoc();
    ask('Shorten');
    await change({ summary: 'Short.' });
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Save' })));
    await settle();
    typeInPage(doc, 'experience.0.title', 'Lead');
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Discard' })));
    await act(async () => void fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Discard' })));
    await settle();
    expect(chats.chat('resume:r1').turns[0].undone).toBe(false);
    // A new draft begins: its steps say nothing about the earlier change.
    typeInPage(doc, 'experience.0.title', 'Chief');
    await settle();
    expect(chats.chat('resume:r1').turns[0].undone).toBe(false);
    expect(chatText()).not.toContain('Undone');
  });

  it('a save whose answer was lost and turns out to be ours marks its changes saved', async () => {
    open();
    await frameDoc();
    ask('Shorten');
    await change({ summary: 'Short.' });
    saveContent.mockImplementationOnce(async (_id, body) => {
      server = { ...server, content: cleaned(RESUME_SHAPE, body.content) as ResumeContentResponse['content'], revision: server.revision + 1 };
      throw { response: { status: 409, data: { detail: 'This resume was changed somewhere else since you opened it.' } } };
    });
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Save' })));
    await settle();
    expect(chats.chat('resume:r1').turns[0].saved).toBe(true);
  });

  it('Show it stands only under the answer that is tinted now', async () => {
    open();
    const doc = await frameDoc();
    ask('Shorten');
    await change({ summary: 'Short.' });
    expect(within(screen.getByTestId('chat-turn')).getByRole('button', { name: 'Show it' })).toBeInTheDocument();
    typeInPage(doc, 'experience.0.title', 'Lead');
    await settle();
    expect(screen.queryByRole('button', { name: 'Show it' })).toBeNull();
  });

  it('the page is frozen while a view is still awaited: nothing typed in the page or over the strip reaches the draft, and the answer comes in once', async () => {
    manual = true;
    open();
    await settle();
    await answerAll();
    const doc = await frameDoc();
    act(() => edit(doc, 'experience.0.bullets.0').focus());
    caretAt(doc, edit(doc, 'experience.0.bullets.0'), 3);
    key(edit(doc, 'experience.0.bullets.0'), 'Enter');
    await settle();
    // A view is awaited. A message is sent meanwhile.
    ask('Shorten');
    const before = JSON.stringify(draftNow());
    key(edit(doc, 'experience.0.bullets.0'), 'a');
    fireEvent.input(edit(doc, 'experience.0.bullets.0'));
    const ev = new (doc.defaultView as unknown as typeof window).InputEvent('beforeinput', { inputType: 'insertText', data: 'z', bubbles: true, cancelable: true });
    act(() => void edit(doc, 'experience.0.bullets.0').dispatchEvent(ev));
    fireEvent.keyDown(screen.getByRole('toolbar'), { key: 'b' });
    expect(JSON.stringify(draftNow())).toBe(before);
    fireEvent.keyDown(screen.getByRole('toolbar'), { key: 'Enter' });
    expect(JSON.stringify(draftNow())).toBe(before);
    const stepsBefore = drafts.get('resume:r1')!.undo.length;
    await change({ summary: 'Short.' });
    expect(draftNow()?.summary).toBe('Short.');
    expect(draftNow()?.experience?.[0].bullets).toEqual(['one', '', 'two']);
    expect(drafts.get('resume:r1')!.undo.length).toBe(stepsBefore + 1);
    expect(chats.chat('resume:r1').turns).toHaveLength(1);
    await answerAll();
    expect(edit(doc, 'summary').textContent).toBe('Short.');
  });

  it('Show it is not offered for a change that only removed something', async () => {
    open();
    await frameDoc();
    ask('Leave out the last bullet');
    await change({ experience: [{ company: 'Acme', title: 'Dev', bullets: ['one'] }] });
    expect(chatText()).toContain('Removed: 1 bullet: Dev, Acme');
    expect(screen.queryByRole('button', { name: 'Show it' })).toBeNull();
    expect(within(screen.getByTestId('chat-turn')).getByRole('button', { name: 'Undo' })).toBeInTheDocument();
  });
});
