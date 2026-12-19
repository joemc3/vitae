import { describe, expect, it } from 'vitest';
import {
  addTurn, afterThrownAway, beforeForRequest, canUndoTurn, emptyChat, markSaved, putBack, reconcile, saveReason, turnsForRequest,
  inEffectIds, type Step, type Turn,
} from './chat';

const turn = (id: string, extra: Partial<Turn> = {}): Turn => ({
  id, you: `ask ${id}`, answer: `done ${id}`, check: [], removed: [], renamed: [], changed: true, undone: false, saved: false, ...extra,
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
