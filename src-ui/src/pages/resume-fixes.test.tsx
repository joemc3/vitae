import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import ResumePage from '@/pages/resume';
import { DraftsProvider, useDrafts } from '@/contexts/drafts-context';
import { ChatsProvider } from '@/contexts/chats-context';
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
  isLeaving: vi.fn(() => false),
  isStoringStopped: vi.fn(() => false),
}));
vi.mock('@/hooks/use-job-postings', () => ({ useJobPostings: () => ({ data: [] }) }));

const getResume = vi.mocked(api.getResume);
const getContent = vi.mocked(api.getResumeContent);
const viewResume = vi.mocked(api.viewResume);
const saveContent = vi.mocked(api.saveResumeContent);

const CSP = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'">';
type Pos = { company?: string; title?: string; bullets?: string[]; employer_group?: string; start_date?: string };
type Obj = { summary?: string; experience?: Pos[]; awards?: { title?: string; issuer?: string; date?: string }[] };
const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;');
// A view of a content as the server's: companies by group (else by name), a heading over several positions
// with data-with, positions inside a company by start date (undated last).
const fld = (p: string, v: string | undefined) => (v === undefined ? '' : `<span data-edit="${p}">${esc(v)}</span>`);
function viewOf(c: Obj): string {
  const list = c.experience ?? [];
  const keys = new Map<string, number[]>();
  list.forEach((p, i) => {
    const k = p.employer_group ? 'g:' + p.employer_group : p.company ? 'n:' + p.company.toLowerCase() : 'a:' + i;
    keys.set(k, [...(keys.get(k) ?? []), i]);
  });
  const pos = (i: number, withCompany: boolean) => {
    const p = list[i];
    return `<div data-item="experience.${i}">${withCompany ? fld(`experience.${i}.company`, p.company) : ''}${fld(`experience.${i}.title`, p.title)}<ul>${(p.bullets ?? [])
      .map((t, j) => `<li>${fld(`experience.${i}.bullets.${j}`, t)}</li>`)
      .join('')}</ul></div>`;
  };
  const exp = [...keys.values()]
    .map((g0) => {
      const g = g0.slice().sort((x, y) => (list[y].start_date ?? '').localeCompare(list[x].start_date ?? '') || x - y);
      if (g.length === 1) return `<div data-company="${g[0]}">${pos(g[0], true)}</div>`;
      const h = list[g[0]].company ?? '';
      const own = (i: number) => list[i].company !== h;
      const w = g.slice(1).filter((i) => !own(i)).map((i) => `experience.${i}.company`).join(' ');
      return `<div data-company="${g.join(' ')}"><span data-edit="experience.${g[0]}.company"${w ? ` data-with="${w}"` : ''}>${esc(h)}</span>${g
        .map((i) => pos(i, i !== g[0] && own(i)))
        .join('')}</div>`;
    })
    .join('');
  const awards = c.awards
    ? `<div data-item="awards">${c.awards.map((a, i) => `<div data-item="awards.${i}">${fld(`awards.${i}.title`, a.title)}${fld(`awards.${i}.issuer`, a.issuer)}</div>`).join('')}</div>`
    : '<div data-add="awards"></div>';
  return `<!doctype html><html><head>${CSP}</head><body>${fld('summary', c.summary)}${exp}${awards}</body></html>`;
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
function Probe() {
  drafts = useDrafts();
  return null;
}

// Views are answered by hand when `manual`: each is a question, answered later.
let manual = false;
let questions: { content: Obj; resolve: () => void; reject: () => void }[] = [];

const settle = async () => {
  for (let i = 0; i < 4; i++) await act(() => new Promise((r) => setTimeout(r, 20)));
};

function open() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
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
const caret = (doc: Document, el: HTMLElement, at: number) => {
  const r = doc.createRange();
  const node = el.firstChild ?? el;
  r.setStart(node, el.firstChild ? at : 0);
  r.collapse(true);
  const s = doc.getSelection()!;
  s.removeAllRanges();
  s.addRange(r);
};
const focusText = (doc: Document, path: string, at?: number) => {
  const el = edit(doc, path);
  act(() => el.focus());
  caret(doc, el, at ?? (el.textContent ?? '').length);
  return el;
};
const key = (el: Element, k: string, init: KeyboardEventInit = {}) => act(() => void fireEvent.keyDown(el, { key: k, ...init }));
const beforeInput = (doc: Document, el: HTMLElement, inputType: string, data?: string) => {
  const ev = new (doc.defaultView as unknown as typeof window).InputEvent('beforeinput', { inputType, data, bubbles: true, cancelable: true });
  act(() => void el.dispatchEvent(ev));
  return ev;
};
const typeInto = (doc: Document, path: string, text: string) =>
  act(() => {
    const el = edit(doc, path);
    el.textContent = text;
    fireEvent.input(el);
  });
const strip = () => screen.getByRole('toolbar');
const group = (name: string) => within(strip()).getByRole('group', { name });
const press = async (g: string, name: string) => {
  const button = within(group(g)).getByRole('button', { name });
  // a click with the pointer: its press must not take the focus out of the page
  expect(fireEvent.mouseDown(button)).toBe(false);
  expect(fireEvent.pointerDown(button)).toBe(false);
  await act(async () => void fireEvent.click(button));
};
const answer = async (i: number) => {
  await act(async () => questions[i].resolve());
  await settle();
};
const bullets = (i = 0) => draftNow()?.experience?.[i]?.bullets;

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(api.isLeaving).mockReturnValue(false);
  manual = false;
  questions = [];
  server = base();
  getResume.mockResolvedValue(row());
  getContent.mockImplementation(async () => clone(server));
  viewResume.mockImplementation((_id, c) => {
    if (!manual) return Promise.resolve({ html: viewOf(c as Obj) });
    return new Promise((resolve, reject) => {
      questions.push({
        content: clone(c as Obj),
        resolve: () => resolve({ html: viewOf(c as Obj) }),
        reject: () => reject(new Error('down')),
      });
    });
  });
  saveContent.mockImplementation(async (_id, body) => {
    server = { ...server, content: cleaned(RESUME_SHAPE, body.content) as ResumeContentResponse['content'], revision: server.revision + 1 };
    return clone(server);
  });
});
afterEach(() => {
  vi.useRealTimers();
});

import { timing } from '@/hooks/use-resume-editor';

const comp = (g: string, company: string, title: string, extra: Partial<Pos> = {}): Pos => ({ company, title, employer_group: g, ...extra });
const names = (c: Pos[] | undefined) => (c ?? []).map((p) => p.company);
const ctrlZ = (doc: Document) => key(doc.activeElement ?? doc.body, 'z', { ctrlKey: true });

describe('A1: the record of the cursor\'s text is made anew after an operation', () => {
  it('Escape after removing the first bullet does not write the removed text over the next one', async () => {
    server.content = { summary: 'Hello', experience: [{ company: 'Acme', title: 'Dev', bullets: ['one', 'two', 'three'] }] };
    open();
    const doc = await frameDoc();
    focusText(doc, 'experience.0.bullets.0');
    await press('Bullet', 'Remove bullet');
    await settle();
    expect(bullets()).toEqual(['two', 'three']);
    key(edit(doc, 'experience.0.bullets.0'), 'Escape');
    await settle();
    expect(bullets()).toEqual(['two', 'three']);
  });

  it('the same after Backspace has removed an emptied line', async () => {
    open();
    const doc = await frameDoc();
    focusText(doc, 'experience.0.bullets.0');
    typeInto(doc, 'experience.0.bullets.0', '');
    key(edit(doc, 'experience.0.bullets.0'), 'Backspace');
    await settle();
    expect(bullets()).toEqual(['two']);
    key(edit(doc, 'experience.0.bullets.0'), 'Escape');
    await settle();
    expect(bullets()).toEqual(['two']);
  });

  it('leaving a text takes nothing from a position removed before it: two employers are not put under one group', async () => {
    server.content = {
      summary: 'Hello',
      experience: [comp('g0', 'Acme', 'Lead'), comp('g1', 'Birch', 'Dev'), comp('g0', 'Acme', 'Junior'), comp('g2', 'Cedar', 'Intern')],
    };
    open();
    const doc = await frameDoc();
    focusText(doc, 'experience.0.company');
    await press('Position', 'Remove position');
    await settle();
    act(() => (doc.activeElement as HTMLElement | null)?.blur());
    await settle();
    const exp = draftNow()?.experience ?? [];
    expect(exp.map((p) => p.employer_group).sort()).toEqual(['g0', 'g1', 'g2']);
  });
});

describe('A2: Undo and Redo', () => {
  it('Escape after undoing a move does not overwrite the neighbour', async () => {
    server.content = { summary: 'Hello', awards: [{ title: 'Aspen' }, { title: 'Beech' }] };
    open();
    const doc = await frameDoc();
    focusText(doc, 'awards.0.title');
    key(edit(doc, 'awards.0.title'), 'ArrowDown', { altKey: true });
    await settle();
    expect(draftNow()?.awards?.map((a) => a.title)).toEqual(['Beech', 'Aspen']);
    ctrlZ(doc);
    await settle();
    key(doc.activeElement!, 'Escape');
    await settle();
    expect(draftNow()?.awards?.map((a) => a.title)).toEqual(['Aspen', 'Beech']);
  });

  it('typing right after an undo, before its view, goes to the text the cursor was in, not to its neighbour', async () => {
    server.content = { summary: 'Hello', awards: [{ title: 'Aspen' }, { title: 'Beech' }] };
    open();
    const doc = await frameDoc();
    focusText(doc, 'awards.0.title');
    key(edit(doc, 'awards.0.title'), 'ArrowDown', { altKey: true });
    await settle();
    manual = true;
    ctrlZ(doc);
    beforeInput(doc, edit(doc, 'awards.1.title'), 'insertText', '!');
    expect(draftNow()?.awards?.map((a) => a.title)).toEqual(['Aspen!', 'Beech']);
    await answer(0);
  });

  it('a company moved and the move undone: the cursor is in its heading and typing keeps its positions together', async () => {
    server.content = {
      summary: 'Hello',
      experience: [comp('g0', 'Xenia', 'Lead'), comp('g1', 'Yarrow', 'Dev'), comp('g1', 'Yarrow', 'Junior')],
    };
    open();
    const doc = await frameDoc();
    focusText(doc, 'experience.1.company');
    key(edit(doc, 'experience.1.company'), 'ArrowUp', { altKey: true });
    await settle();
    manual = true;
    ctrlZ(doc);
    // before the view: typed into all positions of the heading
    beforeInput(doc, doc.activeElement as HTMLElement, 'insertText', 's');
    expect(names(draftNow()?.experience)).toEqual(['Xenia', 'Yarrows', 'Yarrows']);
    await answer(0);
    act(() => (doc.activeElement as HTMLElement | null)?.blur());
    const exp = draftNow()?.experience ?? [];
    expect(exp[1].employer_group).toBe('g1');
    expect(exp[2].employer_group).toBe('g1');
  });

  it('a company renamed, left, entered again, undone and left keeps its group, and nothing is unsaved', async () => {
    server.content = { summary: 'Hello', experience: [comp('g1', 'Birch', 'Dev')] };
    open();
    const doc = await frameDoc();
    focusText(doc, 'experience.0.company');
    typeInto(doc, 'experience.0.company', 'Beech');
    act(() => edit(doc, 'experience.0.company').blur());
    await settle();
    expect(draftNow()?.experience?.[0].employer_group).toBeUndefined();
    focusText(doc, 'experience.0.company');
    ctrlZ(doc);
    await settle();
    expect(names(draftNow()?.experience)).toEqual(['Birch']);
    act(() => edit(doc, 'experience.0.company').blur());
    await settle();
    expect(draftNow()?.experience?.[0].employer_group).toBe('g1');
    expect(drafts.isUnsaved('resume:r1')).toBe(false);
  });
});

describe('A3: input methods', () => {
  it('a composition begun after Enter, with the view arriving during it, goes to the new line', async () => {
    open();
    const doc = await frameDoc();
    focusText(doc, 'experience.0.bullets.0');
    manual = true;
    key(edit(doc, 'experience.0.bullets.0'), 'Enter');
    const old = edit(doc, 'experience.0.bullets.0');
    act(() => void fireEvent.compositionStart(old));
    old.textContent = 'onekana';
    act(() => void fireEvent.input(old));
    await answer(0); // the view comes while composing: it waits
    expect(edit(doc, 'experience.0.bullets.1')?.textContent).not.toBe('kana');
    act(() => void fireEvent.compositionEnd(old, { data: 'kana' }));
    await settle();
    expect(bullets()).toEqual(['one', 'kana', 'two']);
    expect(doc.activeElement).toBe(edit(doc, 'experience.0.bullets.1'));
  });

  it('the Enter that confirms a conversion (keyCode 229, no isComposing) does not split the line', async () => {
    open();
    const doc = await frameDoc();
    const el = focusText(doc, 'experience.0.bullets.0');
    act(() => void fireEvent.keyDown(el, { key: 'Enter', keyCode: 229 }));
    await settle();
    expect(draftNow()).toBeUndefined();
  });
});

describe('A4: a press elsewhere while the page is awaited', () => {
  it('is followed: what is typed next goes to the text that was pressed; Tab does nothing', async () => {
    open();
    const doc = await frameDoc();
    focusText(doc, 'experience.0.bullets.0');
    manual = true;
    key(edit(doc, 'experience.0.bullets.0'), 'Enter');
    beforeInput(doc, edit(doc, 'experience.0.bullets.0'), 'insertText', 'new');
    expect(fireEvent.keyDown(edit(doc, 'experience.0.bullets.0'), { key: 'Tab' })).toBe(false);
    // "two" is the second line of the page shown and the third of the draft.
    const two = edit(doc, 'experience.0.bullets.1');
    expect(fireEvent.mouseDown(two)).toBe(true);
    act(() => two.focus());
    beforeInput(doc, two, 'insertText', 'Q');
    key(two, 'Home');
    beforeInput(doc, two, 'insertText', 'Z');
    expect(bullets()).toEqual(['one', 'new', 'ZtwoQ']);
    await answer(0);
    await settle();
    expect(doc.activeElement).toBe(edit(doc, 'experience.0.bullets.2'));
    expect(edit(doc, 'experience.0.bullets.2').textContent).toBe('ZtwoQ');
  });

  it('is stopped when it is not certain where that text is now', async () => {
    server = { ...base(), content: { summary: 'Hello', experience: [{ company: 'Acme', title: 'Dev', bullets: ['same', 'x', 'same'] }] } };
    open();
    const doc = await frameDoc();
    focusText(doc, 'experience.0.bullets.1');
    manual = true;
    fireEvent.keyDown(edit(doc, 'experience.0.bullets.1'), { key: 'ArrowUp', altKey: true });
    expect(bullets()).toEqual(['x', 'same', 'same']);
    expect(fireEvent.mouseDown(edit(doc, 'experience.0.bullets.0'))).toBe(false);
    await answer(0);
  });

  it('asks again by itself while the page cannot be had', async () => {
    const was = timing.retryMs;
    timing.retryMs = 30;
    try {
      open();
      const doc = await frameDoc();
      focusText(doc, 'experience.0.bullets.0');
      manual = true;
      key(edit(doc, 'experience.0.bullets.0'), 'Enter');
      await act(async () => questions[0].reject());
      await settle();
      expect(questions.length).toBeGreaterThan(1);
      await act(async () => questions[questions.length - 1].reject());
      await settle();
      expect(questions.length).toBeGreaterThan(2);
      await answer(questions.length - 1);
      expect(doc.activeElement).toBe(edit(doc, 'experience.0.bullets.1'));
    } finally {
      timing.retryMs = was;
    }
  });
});

describe('A10 and A9: names and the first field', () => {
  it('names every button by what it acts on', async () => {
    open();
    const doc = await frameDoc();
    focusText(doc, 'experience.0.bullets.0');
    for (const n of ['Add bullet below', 'Move bullet up', 'Move bullet down', 'Remove bullet', 'Add position at this company', 'Remove position', 'Add another company below', 'Move company up', 'Move company down']) {
      expect(within(strip()).getByRole('button', { name: n }), n).toBeInTheDocument();
    }
  });

  it('puts the cursor of a new position in its title, the first field on the page', async () => {
    open();
    const doc = await frameDoc();
    focusText(doc, 'experience.0.title');
    await press('Company', 'Add another company below');
    await settle();
    expect(doc.activeElement).toBe(edit(doc, 'experience.1.title'));
  });
});

describe('a lone company renamed to the name of another', () => {
  it('is drawn as one company before any Save', async () => {
    server.content = { summary: 'Hello', experience: [{ company: 'Acme', title: 'a', bullets: ['x'] }, { company: 'Beta', title: 'b', bullets: ['y'] }] };
    open();
    const doc = await frameDoc();
    expect(doc.querySelectorAll('[data-company]')).toHaveLength(2);
    focusText(doc, 'experience.1.company');
    typeInto(doc, 'experience.1.company', 'Acme');
    act(() => (doc.activeElement as HTMLElement | null)?.blur());
    await settle();
    expect(saveContent).not.toHaveBeenCalled();
    expect(doc.querySelectorAll('[data-company]')).toHaveLength(1);
  });
});

describe('C1, C2, C4, C5', () => {
  it('Undo and Redo in the bar keep the cursor in the page when pressed', async () => {
    open();
    const doc = await frameDoc();
    focusText(doc, 'summary');
    typeInto(doc, 'summary', 'Hello!');
    const undoButton = screen.getByRole('button', { name: 'Undo' });
    expect(fireEvent.mouseDown(undoButton)).toBe(false);
    expect(fireEvent.pointerDown(screen.getByRole('button', { name: 'Redo' }))).toBe(false);
  });

  it('Undo of an operation goes to the cursor before it and Redo to the target after it', async () => {
    open();
    const doc = await frameDoc();
    const el = focusText(doc, 'experience.0.bullets.0', 2);
    void el;
    key(edit(doc, 'experience.0.bullets.0'), 'Enter');
    await settle();
    expect(bullets()).toEqual(['on', 'e', 'two']);
    manual = true;
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Undo' })));
    beforeInput(doc, edit(doc, 'experience.0.bullets.0'), 'insertText', 'q');
    expect(bullets()).toEqual(['onqe', 'two']);
    await answer(0);
  });

  it('Redo goes to the line the operation made', async () => {
    open();
    const doc = await frameDoc();
    focusText(doc, 'experience.0.bullets.0', 2);
    key(edit(doc, 'experience.0.bullets.0'), 'Enter');
    await settle();
    manual = true;
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Undo' })));
    await answer(0);
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Redo' })));
    beforeInput(doc, doc.activeElement as HTMLElement, 'insertText', 'r');
    expect(bullets()).toEqual(['on', 're', 'two']);
    await answer(1);
  });

  it('the focus stays on Save after a Save by keyboard', async () => {
    open();
    const doc = await frameDoc();
    typeInto(doc, 'summary', 'Hello!');
    const save = screen.getByRole('button', { name: 'Save' });
    act(() => save.focus());
    await act(async () => void fireEvent.click(save));
    await settle();
    expect(saveContent).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(save);
    expect(save).toHaveAttribute('aria-disabled', 'true');
    saveContent.mockClear();
    await act(async () => void fireEvent.click(save));
    expect(saveContent).not.toHaveBeenCalled();
  });

  it('Add… says whether it is open, Escape closes it and goes back to the button, the next to the text', async () => {
    server.content = { summary: 'Hello', experience: [{ company: 'Acme', bullets: ['one'] }] };
    open();
    const doc = await frameDoc();
    focusText(doc, 'experience.0.company');
    key(doc.activeElement!, 'F10', { altKey: true });
    const add = within(strip()).getByRole('button', { name: 'Add a field' });
    expect(add).toHaveAttribute('aria-expanded', 'false');
    act(() => add.focus());
    await act(async () => void fireEvent.click(add));
    expect(add).toHaveAttribute('aria-expanded', 'true');
    const menu = within(strip()).getByRole('menu');
    expect(add.getAttribute('aria-controls')).toBe(menu.id);
    key(add, 'Escape');
    expect(within(strip()).queryByRole('menu')).toBeNull();
    expect(add).toHaveAttribute('aria-expanded', 'false');
    expect(document.activeElement).toBe(add);
    key(add, 'Escape');
    await settle();
    expect(doc.activeElement).toBe(edit(doc, 'experience.0.company'));
  });

  it('choosing a field closes the list', async () => {
    server.content = { summary: 'Hello', experience: [{ company: 'Acme', bullets: ['one'] }] };
    open();
    const doc = await frameDoc();
    focusText(doc, 'experience.0.company');
    await act(async () => void fireEvent.click(within(strip()).getByRole('button', { name: 'Add a field' })));
    await act(async () => void fireEvent.click(within(strip()).getByRole('menuitem', { name: 'Add title' })));
    await settle();
    expect(within(strip()).queryByRole('menu')).toBeNull();
  });
});

describe('a view that comes late', () => {
  it('drawn after the next Enter it ends nothing: what is typed is not lost', async () => {
    open();
    const doc = await frameDoc();
    focusText(doc, 'experience.0.bullets.0');
    manual = true;
    const line = () => (doc.activeElement && doc.activeElement !== doc.body ? (doc.activeElement as HTMLElement) : edit(doc, 'experience.0.bullets.0'));
    key(line(), 'Enter');
    beforeInput(doc, line(), 'insertText', 'a');
    // The answer is here, and the next Enter comes in the same breath.
    await act(async () => {
      questions[0].resolve();
      await Promise.resolve();
      fireEvent.keyDown(line(), { key: 'Enter' });
    });
    for (const c of 'bcd') {
      const el = line();
      if (fireEvent.keyDown(el, { key: c })) beforeInput(doc, el, 'insertText', c);
    }
    await answer(questions.length - 1);
    await settle();
    expect(bullets()?.join('|').replace(/\|two$/, '')).toContain('bcd');
    expect(bullets()).toContain('two');
    expect(doc.querySelectorAll('[data-edit^="experience.0.bullets."]').length).toBe(bullets()!.length);
  });
});

describe('a press during the wait means the text that is seen there', () => {
  const four = () => {
    server.content = { summary: 'Hello', experience: [{ company: 'Acme', title: 'Dev', bullets: ['Ash', 'Bay', 'Cob', 'Dew'] }] };
  };
  const clickSeen = (doc: Document, text: string) => {
    const el = [...doc.querySelectorAll<HTMLElement>('[data-edit^="experience.0.bullets."]')].find((x) => x.textContent === text)!;
    expect(el, text).toBeTruthy();
    expect(fireEvent.mouseDown(el)).toBe(true);
    act(() => el.focus());
    beforeInput(doc, el, 'insertText', '!');
  };

  it('after a line was removed', async () => {
    four();
    open();
    const doc = await frameDoc();
    focusText(doc, 'experience.0.bullets.0');
    manual = true;
    await press('Bullet', 'Remove bullet');
    clickSeen(doc, 'Cob');
    expect(bullets()).toEqual(['Bay', 'Cob!', 'Dew']);
    await answer(0);
    expect(doc.activeElement?.textContent).toBe('Cob!');
  });

  it('after a line was moved', async () => {
    four();
    open();
    const doc = await frameDoc();
    focusText(doc, 'experience.0.bullets.0');
    manual = true;
    key(edit(doc, 'experience.0.bullets.0'), 'ArrowDown', { altKey: true });
    clickSeen(doc, 'Ash');
    expect(bullets()).toEqual(['Bay', 'Ash!', 'Cob', 'Dew']);
    await answer(0);
  });

  it('after a line was added', async () => {
    four();
    open();
    const doc = await frameDoc();
    focusText(doc, 'experience.0.bullets.0', 3);
    manual = true;
    key(edit(doc, 'experience.0.bullets.0'), 'Enter');
    clickSeen(doc, 'Bay');
    expect(bullets()).toEqual(['Ash', '', 'Bay!', 'Cob', 'Dew']);
    await answer(0);
  });
});

describe('Save with the cursor still in a company name', () => {
  const two = () => {
    server.content = {
      summary: 'Hello',
      experience: [
        { company: 'Acme', title: 'a', bullets: ['x'], employer_group: 'g0' },
        { company: 'Birch', title: 'b', bullets: ['y'], employer_group: 'g1' },
      ],
    };
  };
  it('settles the name first: one company is what is saved', async () => {
    two();
    open();
    const doc = await frameDoc();
    focusText(doc, 'experience.1.company');
    typeInto(doc, 'experience.1.company', 'Acme');
    const button = screen.getByRole('button', { name: 'Save' });
    expect(fireEvent.mouseDown(button)).toBe(false);
    await act(async () => void fireEvent.click(button));
    await settle();
    const sent = (saveContent.mock.calls[0][1].content as Obj).experience as (Pos & { employer_group?: string; company?: string })[];
    expect(sent[1].employer_group).toBe(sent[0].employer_group);
    // Leaving the text afterwards changes nothing any more.
    act(() => (doc.activeElement as HTMLElement | null)?.blur());
    await settle();
    expect(draftNow()?.experience).toEqual(server.content.experience);
    expect(screen.getByRole('button', { name: 'Save' }).getAttribute('aria-disabled')).toBe('true');
  });

  it('undo inside the name does not skip the settling', async () => {
    two();
    open();
    const doc = await frameDoc();
    focusText(doc, 'experience.1.company');
    typeInto(doc, 'experience.1.company', 'Acme');
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Undo' })));
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Redo' })));
    act(() => (doc.activeElement as HTMLElement | null)?.blur());
    await settle();
    const now = draftNow()!.experience as (Pos & { employer_group?: string; company?: string })[];
    expect(now[1].company).toBe('Acme');
    expect(now[1].employer_group).toBe(now[0].employer_group);
  });

  it('undo of another text leaves two companies of one name apart', async () => {
    two();
    (server.content as { experience: { company: string }[] }).experience[1].company = 'Acme';
    const clock = vi.spyOn(Date, 'now');
    let time = 1_800_000_000_000;
    clock.mockImplementation(() => time);
    try {
      open();
      const doc = await frameDoc();
      focusText(doc, 'experience.0.bullets.0');
      typeInto(doc, 'experience.0.bullets.0', 'xa');
      time += 5000;
      typeInto(doc, 'experience.0.bullets.0', 'xab');
      focusText(doc, 'experience.1.company');
      await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Undo' })));
      expect(bullets()).toEqual(['xa']);
      act(() => (doc.activeElement as HTMLElement | null)?.blur());
      await settle();
      const now = draftNow()!.experience as { employer_group?: string }[];
      expect(now.map((e) => e.employer_group)).toEqual(['g0', 'g1']);
    } finally {
      clock.mockRestore();
    }
  });
});

describe('a button pressed in the middle of a word of an input method', () => {
  it('acts on the whole word, and the cursor stays in the page', async () => {
    open();
    const doc = await frameDoc();
    const el = focusText(doc, 'experience.0.bullets.0');
    const say = (type: string) => el.dispatchEvent(new (doc.defaultView as unknown as typeof window).CompositionEvent(type, { bubbles: true, data: 'wor' }));
    // As a browser does: leaving the text ends the word.
    el.addEventListener('blur', () => void say('compositionend'), { once: true });
    act(() => void say('compositionstart'));
    typeInto(doc, 'experience.0.bullets.0', 'one wor');
    await press('Bullet', 'Add bullet below');
    expect(bullets()).toEqual(['one wor', '', 'two']);
    await settle();
    expect(doc.activeElement).toBe(edit(doc, 'experience.0.bullets.1'));
  });
});
