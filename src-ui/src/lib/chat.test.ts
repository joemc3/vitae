import { describe, expect, it } from 'vitest';
import {
  addTurn, afterThrownAway, beforeForRequest, canUndoTurn, emptyChat, markSaved, putBack, reconcile, saveReason, turnsForRequest,
  inEffectIds, afterReplaced, rememberRevision, tellRevision, type Chat, type Step, type Turn,
} from './chat';

const turn = (id: string, extra: Partial<Turn> = {}): Turn => ({
  id, you: `ask ${id}`, answer: `done ${id}`, check: [], removed: [], renamed: [], unmarked: [], notShown: [], changed: true, undone: false, replaced: false, saved: false, ...extra,
});

describe('the box', () => {
  it('takes the message back first, on a line of its own when something is there', () => {
    expect(putBack('', 'Shorten')).toBe('Shorten');
    expect(putBack('  ', 'Shorten')).toBe('Shorten');
    expect(putBack('and more', 'Shorten')).toBe('Shorten\nand more');
  });
});

describe('the turns', () => {
  it('keeps at most 30, the oldest going, and sends the last ten', () => {
    let chat = emptyChat;
    for (let i = 0; i < 35; i++) chat = addTurn(chat, turn(String(i), { changed: false }), null);
    expect(chat.turns).toHaveLength(30);
    expect(chat.turns[0].id).toBe('5');
    expect(turnsForRequest(chat)).toHaveLength(10);
    expect(turnsForRequest(chat)[9]).toEqual({ you: 'ask 34', answer: 'done 34', undone: false });
  });

  it('keeps the old sections of the newest change only, and none when it was undone', () => {
    let chat = addTurn(emptyChat, turn('a'), { summary: 'one' });
    chat = addTurn(chat, turn('b', { changed: false }), null);
    expect(beforeForRequest(chat)).toEqual({ summary: 'one' });
    chat = addTurn(chat, turn('c'), { summary: 'two' });
    expect(beforeForRequest(chat)).toEqual({ summary: 'two' });
    chat = { ...chat, turns: chat.turns.map((t) => (t.id === 'c' ? { ...t, undone: true } : t)) };
    expect(beforeForRequest(chat)).toBeNull();
  });
});

describe('what became of a change', () => {
  const from = { n: 0 };
  const after = { n: 1 };
  const froms = new Map<string, Step>([['a', { from, after }]]);

  it('is undone when what it made is not in the draft any more, and back when redone', () => {
    const turns = [turn('a')];
    expect(reconcile(turns, { now: after, undo: [from] }, froms)).toBe(turns);
    const undone = reconcile(turns, { now: from, undo: [] }, froms);
    expect(undone[0].undone).toBe(true);
    expect(reconcile(undone, { now: after, undo: [from] }, froms)[0].undone).toBe(false);
  });

  it('is told for a saved change too, and the new object a save put in the draft keeps it', () => {
    const stored = { n: 9 };
    const saved = [turn('a', { saved: true })];
    expect(reconcile(saved, { now: from, undo: [] }, froms)[0].undone).toBe(true);
    const moved = new Map<string, Step>([['a', { from, after: stored }]]);
    expect(reconcile(saved, { now: stored, undo: [from] }, moved)).toBe(saved);
    expect(canUndoTurn(saved[0], { now: stored, undo: [from] }, moved)).toBe(true);
  });

  it('stays undone when something is typed after the undo (the old content is among the steps again)', () => {
    const typed = { n: 2 };
    expect(reconcile([turn('a')], { now: typed, undo: [from] }, froms)[0].undone).toBe(true);
  });

  it('is still there after more typing', () => {
    expect(reconcile([turn('a')], { now: { n: 3 }, undo: [from, after] }, froms)[0].undone).toBe(false);
  });

  it('keeps what it says without a draft, or when its contents are not known (after a reload)', () => {
    const turns = [turn('a'), turn('b'), turn('c', { saved: true })];
    expect(reconcile(turns, undefined, froms)).toBe(turns);
    expect(reconcile(turns, { now: from, undo: [] }, froms)[1].undone).toBe(false);
    expect(reconcile(turns, { now: from, undo: [] }, new Map())[2].undone).toBe(false);
  });

  it('offers Undo only for the newest step', () => {
    const t = turn('a');
    expect(canUndoTurn(t, { now: after, undo: [from] }, froms)).toBe(true);
    expect(canUndoTurn(t, { now: { n: 3 }, undo: [from, after] }, froms)).toBe(false);
    expect(canUndoTurn(t, { now: from, undo: [] }, froms)).toBe(false);
  });

  it('gives the save its reason and marks a change as saved as it is now', () => {
    const turns = [turn('a', { undone: true }), turn('b', { changed: false })];
    expect(saveReason(turns)).toBe('edit');
    const more = [...turns, turn('c')];
    expect(saveReason(more)).toBe('chat');
    const saved = markSaved(more, inEffectIds(more));
    expect(saved.map((t) => t.saved)).toEqual([false, false, true]);
    expect(saveReason(saved)).toBe('edit');
    expect(markSaved(saved, inEffectIds(saved))).toBe(saved);
    // A saved change that was undone is not in the next save: it is not saved any more.
    const undone = saved.map((t) => (t.id === 'c' ? { ...t, undone: true } : t));
    expect(markSaved(undone, inEffectIds(undone)).map((t) => t.saved)).toEqual([false, false, false]);
  });

  it('is there again, when the draft is thrown away, if it was saved', () => {
    const turns = [turn('a'), turn('b', { saved: true, undone: true }), turn('c', { changed: false }), turn('d', { saved: true })];
    expect(afterThrownAway(turns).map((t) => t.undone)).toEqual([true, false, false, false]);
  });
});

describe('the revision the turns speak of', () => {
  const chatAt = (revision?: number, turns = [turn('a')]): Chat => ({ turns, box: '', before: { summary: 'one' }, asking: null, ...(revision === undefined ? {} : { revision }) });

  it('is taken when a turn is added', () => {
    expect(addTurn(emptyChat, turn('a'), null, 3).revision).toBe(3);
    expect(addTurn(chatAt(2), turn('b'), null).revision).toBe(2);
  });

  it('is remembered after our own save, only where there are turns, and not twice', () => {
    expect(rememberRevision(emptyChat, 4)).toBe(emptyChat);
    const c = chatAt(1);
    expect(rememberRevision(c, 1)).toBe(c);
    expect(rememberRevision(c, 2).revision).toBe(2);
    expect(rememberRevision(c, 2).turns).toBe(c.turns);
  });

  it('tells nothing for the same or an older revision, and nothing for an empty conversation', () => {
    const c = chatAt(3);
    expect(tellRevision(c, 3)).toBe(c);
    expect(tellRevision(c, 2)).toBe(c);
    expect(tellRevision(emptyChat, 9)).toBe(emptyChat);
  });

  it('takes the number of a conversation that has none, and tells nothing', () => {
    const c = chatAt();
    const next = tellRevision(c, 5);
    expect(next.revision).toBe(5);
    expect(next.turns).toBe(c.turns);
    expect(next.before).toEqual({ summary: 'one' });
  });

  it('tells the changed turns undone, forgets the old sections and takes the number when the stored text is newer', () => {
    const c = chatAt(1, [turn('a'), turn('b', { changed: false }), turn('c', { undone: true })]);
    const next = tellRevision(c, 2);
    expect(next.turns.map((t) => t.replaced)).toEqual([true, false, false]);
    expect(next.turns.map((t) => t.undone)).toEqual([false, false, true]);
    expect(next.before).toBeNull();
    expect(next.revision).toBe(2);
    // A second look at it changes nothing.
    expect(tellRevision(next, 2)).toBe(next);
  });

  it('afterReplaced brings the revision along when it is given, and is as before when it is not', () => {
    expect(afterReplaced(chatAt(1), 7).revision).toBe(7);
    expect(afterReplaced(chatAt(1)).revision).toBe(1);
    expect(afterReplaced(emptyChat, 7)).toBe(emptyChat);
    const done = { ...chatAt(7), before: null, turns: [turn('a', { undone: true })] };
    expect(afterReplaced(done, 7)).toBe(done);
  });
});

describe('a replaced turn', () => {
  const replaced = turn('r', { replaced: true });
  it('is told by afterReplaced and tellRevision, never as undone, and stays out of every count', () => {
    const c = { ...emptyChat, turns: [turn('a'), turn('b', { undone: true })], before: { x: 1 }, revision: 1 };
    const next = tellRevision(c, 2);
    expect(next.turns.map((t) => [t.undone, t.replaced])).toEqual([[false, true], [true, false]]);
    expect(turnsForRequest(next)[0].undone).toBe(false);
    expect(inEffectIds([replaced]).size).toBe(0);
    expect(saveReason([replaced])).toBe('edit');
    expect(markSaved([replaced], new Set())).toEqual([replaced]);
    expect(afterThrownAway([replaced])).toEqual([replaced]);
    expect(beforeForRequest({ ...emptyChat, turns: [replaced], before: { x: 1 } })).toBeNull();
    const froms = new Map<string, Step>([['r', { from: 1, after: 2 }]]);
    expect(reconcile([replaced], { now: 9, undo: [] }, froms)).toEqual([replaced]);
    expect(canUndoTurn(replaced, { now: 2, undo: [1] }, froms)).toBe(false);
  });
});
