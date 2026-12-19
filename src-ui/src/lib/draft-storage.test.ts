import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearStoredDrafts, draftKey, loadChats, loadDrafts, storeChats, storeDrafts } from '@/lib/draft-storage';
import { setText, startDraft } from '@/components/page-editor/draft';
import { RESUME_SHAPE as shape } from '@/components/page-editor/resume-shape';

const base = { content: { summary: 'Hello' }, revision: 3 };
const typed = () => setText(startDraft(shape, base), ['summary'], 'Hello there', { time: 0 });
const SHAPES = { resume: shape };

afterEach(() => {
  vi.restoreAllMocks();
  sessionStorage.clear();
});

describe('draft storage, full', () => {
  it('removes the older value when the new one does not fit, so that a reload never brings it back', () => {
    storeDrafts('p1', { 'resume:r1': typed() });
    const older = sessionStorage.getItem('vitae.draft.p1.resume.r1');
    expect(older).toContain('Hello there');
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    storeDrafts('p1', { 'resume:r1': setText(typed(), ['summary'], 'Hello there, longer', { time: 5000 }) });
    expect(sessionStorage.getItem('vitae.draft.p1.resume.r1')).toBeNull();
  });
});

describe('draft storage', () => {
  it('stores a draft that has something to lose under the person, the kind and the id, and loads it again', () => {
    storeDrafts('p1', { [draftKey('resume', 'r1')]: typed() });
    expect(Object.keys(sessionStorage)).toEqual(['vitae.draft.p1.resume.r1']);
    const loaded = loadDrafts('p1', SHAPES);
    const d = loaded['resume:r1'];
    expect(d.now).toEqual({ summary: 'Hello there' });
    expect(d.base).toEqual(base);
    expect(d.undo).toEqual([]);
    expect(d.conflict).toBe(false);
  });

  it('stores nothing for a draft that is not dirty, and removes what was there', () => {
    storeDrafts('p1', { 'resume:r1': typed() });
    storeDrafts('p1', { 'resume:r1': startDraft(shape, base) });
    expect(Object.keys(sessionStorage)).toEqual([]);
  });

  it('keeps a save nobody answered, and a conflict', () => {
    const d = { ...startDraft(shape, base), unanswered: { summary: 'Sent' }, conflict: true };
    storeDrafts('p1', { 'resume:r1': d });
    const back = loadDrafts('p1', SHAPES)['resume:r1'];
    expect(back.unanswered).toEqual({ summary: 'Sent' });
    expect(back.conflict).toBe(true);
  });

  it('removes another person\'s drafts when loading, and never shows them', () => {
    storeDrafts('p2', { 'resume:r9': typed() });
    storeDrafts('p1', { 'resume:r1': typed() });
    const loaded = loadDrafts('p1', SHAPES);
    expect(Object.keys(loaded)).toEqual(['resume:r1']);
    expect(Object.keys(sessionStorage)).toEqual(['vitae.draft.p1.resume.r1']);
  });

  it('drops a draft that does not fit the shape, or is not readable', () => {
    sessionStorage.setItem('vitae.draft.p1.resume.a', JSON.stringify({ base, now: { summary: 5 }, unanswered: null }));
    sessionStorage.setItem('vitae.draft.p1.resume.b', JSON.stringify({ base: { content: {}, revision: 'x' }, now: {} }));
    sessionStorage.setItem('vitae.draft.p1.resume.c', '{not json');
    sessionStorage.setItem('vitae.draft.p1.resume.d', JSON.stringify({ base, now: base.content, unanswered: { experience: 3 } }));
    sessionStorage.setItem('vitae.draft.p1.site.e', JSON.stringify({ base, now: { summary: 'x' } }));
    sessionStorage.setItem('vitae.draft.p1.resume.f', JSON.stringify({ base, now: base.content, unanswered: null }));
    expect(loadDrafts('p1', SHAPES)).toEqual({});
    expect(Object.keys(sessionStorage)).toEqual([]);
  });

  it('ignores a storage that is full: the draft lives on in memory', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    expect(() => storeDrafts('p1', { 'resume:r1': typed() })).not.toThrow();
  });

  it('ignores a storage that is forbidden', () => {
    vi.spyOn(globalThis, 'sessionStorage', 'get').mockImplementation(() => {
      throw new DOMException('no', 'SecurityError');
    });
    expect(() => storeDrafts('p1', { 'resume:r1': typed() })).not.toThrow();
    expect(loadDrafts('p1', SHAPES)).toEqual({});
    expect(() => clearStoredDrafts()).not.toThrow();
  });

  it('clearStoredDrafts takes every draft of every person, and only drafts', () => {
    storeDrafts('p1', { 'resume:r1': typed() });
    storeDrafts('p2', { 'resume:r2': typed() });
    sessionStorage.setItem('vitae.profile-forms.p1', '{}');
    clearStoredDrafts();
    expect(Object.keys(sessionStorage)).toEqual(['vitae.profile-forms.p1']);
  });
});

describe('conversation storage', () => {
  const turn = (id: string) => ({ id, you: 'Shorten', answer: 'Done', check: ['PhD'], removed: [], renamed: [], unmarked: [], notShown: [], changed: true, undone: false, replaced: false, saved: false });
  const chat = (n = 1, box = '') => ({ turns: Array.from({ length: n }, (_, i) => turn(`t${i}`)), box, before: { summary: 'x' }, asking: null });

  it('keeps a conversation under a prefix of its own, apart from the drafts', () => {
    storeChats('p1', { 'resume:r1': chat(2, 'half') });
    expect(Object.keys(sessionStorage)).toEqual(['vitae.chat.p1.resume.r1']);
    // Storing drafts does not remove it.
    storeDrafts('p1', {});
    expect(loadChats('p1')['resume:r1']).toEqual(chat(2, 'half'));
  });

  it('stores nothing for an empty one, and removes what was there', () => {
    storeChats('p1', { 'resume:r1': chat() });
    storeChats('p1', { 'resume:r1': { turns: [], box: '', before: null, asking: null } });
    expect(Object.keys(sessionStorage)).toEqual([]);
  });

  it('puts a message that was on its way back into the box when loading', () => {
    storeChats('p1', { 'resume:r1': { ...chat(1, 'next'), asking: 'Shorten it' } });
    expect(JSON.parse(sessionStorage.getItem('vitae.chat.p1.resume.r1')!).asking).toBe('Shorten it');
    const back = loadChats('p1')['resume:r1'];
    expect(back.box).toBe('Shorten it\nnext');
    expect(back.asking).toBeNull();
  });

  it('keeps the two lists and the revision, and reads an older turn or a wrong type as empty and no number', () => {
    const full = { ...turn('a'), unmarked: ['LinkedIn: https://a.example.com'], notShown: ['Awards'] };
    const older: Record<string, unknown> = { ...turn('b') };
    delete older.unmarked;
    delete older.notShown;
    const wrong = { ...turn('c'), unmarked: 'x', notShown: [1] };
    sessionStorage.setItem('vitae.chat.p1.site.s1', JSON.stringify({ turns: [full, older, wrong], box: '', before: null, revision: 4 }));
    const back = loadChats('p1')['site:s1'];
    expect(back.turns[0].unmarked).toEqual(['LinkedIn: https://a.example.com']);
    expect(back.turns[0].notShown).toEqual(['Awards']);
    expect(back.turns[1].unmarked).toEqual([]);
    expect(back.turns[2].unmarked).toEqual([]);
    expect(back.turns[2].notShown).toEqual([]);
    expect(back.revision).toBe(4);
    sessionStorage.setItem('vitae.chat.p1.site.s2', JSON.stringify({ turns: [full], box: '', before: null, revision: 'x' }));
    sessionStorage.setItem('vitae.chat.p1.site.s3', JSON.stringify({ turns: [full], box: '', before: null, revision: 1.5 }));
    sessionStorage.setItem('vitae.chat.p1.site.s4', JSON.stringify({ turns: [full], box: '', before: null }));
    const more = loadChats('p1');
    expect(more['site:s2'].revision).toBeUndefined();
    expect(more['site:s3'].revision).toBeUndefined();
    expect(more['site:s4'].revision).toBeUndefined();
    // And it is written back with the revision.
    storeChats('p1', { 'site:s1': back });
    expect(JSON.parse(sessionStorage.getItem('vitae.chat.p1.site.s1')!).revision).toBe(4);
  });

  it('keeps what was renamed, reads an older turn without it, and drops one that is not right', () => {
    const named = { ...turn('a'), renamed: [{ from: 'Bookkeeper', to: 'Buchhalter' }] };
    const older: Record<string, unknown> = { ...turn('b') };
    delete older.renamed;
    sessionStorage.setItem(
      'vitae.chat.p1.resume.r1',
      JSON.stringify({ turns: [named, older, { ...turn('c'), renamed: [{ from: 'x' }] }, { ...turn('d'), renamed: 'x' }], box: '', before: null })
    );
    const back = loadChats('p1')['resume:r1'];
    expect(back.turns.map((t) => t.id)).toEqual(['a', 'b']);
    expect(back.turns[0].renamed).toEqual([{ from: 'Bookkeeper', to: 'Buchhalter' }]);
    expect(back.turns[1].renamed).toEqual([]);
  });

  it('removes another person\'s when loading, and never shows them', () => {
    storeChats('p2', { 'resume:r9': chat() });
    storeChats('p1', { 'resume:r1': chat() });
    expect(Object.keys(loadChats('p1'))).toEqual(['resume:r1']);
    expect(Object.keys(sessionStorage)).toEqual(['vitae.chat.p1.resume.r1']);
  });

  it('drops what does not fit and keeps the rest, at most 30 turns', () => {
    sessionStorage.setItem('vitae.chat.p1.resume.r1', JSON.stringify({ turns: [turn('a'), { id: 5 }, ...Array.from({ length: 40 }, (_, i) => turn(`z${i}`))], box: 3, before: 'no' }));
    const back = loadChats('p1')['resume:r1'];
    expect(back.turns).toHaveLength(30);
    expect(back.box).toBe('');
    expect(back.before).toBeNull();
    sessionStorage.setItem('vitae.chat.p1.resume.r2', '{nonsense');
    expect(loadChats('p1')['resume:r2']).toBeUndefined();
    expect(sessionStorage.getItem('vitae.chat.p1.resume.r2')).toBeNull();
  });

  it('is cleared by Log out together with the drafts, and storage that is full or forbidden is ignored', () => {
    storeChats('p1', { 'resume:r1': chat() });
    storeDrafts('p1', { 'resume:r1': typed() });
    sessionStorage.setItem('other', 'kept');
    clearStoredDrafts();
    expect(Object.keys(sessionStorage)).toEqual(['other']);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('full');
    });
    expect(() => storeChats('p1', { 'resume:r1': chat() })).not.toThrow();
  });
});
