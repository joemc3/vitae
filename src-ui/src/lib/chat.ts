// The conversation beside a page: what was asked, what was answered, and what became of each
// change. Pure; nothing here knows what a resume is. The contents a turn began from and made are
// objects in memory (`froms`, by turn id): undo steps keep the objects, so an object tells whether
// a step is still there.

/** What a change began from, and what it made. */
export interface Step {
  from: unknown;
  /** Replaced when a save puts what the server stored in the draft's place. */
  after: unknown;
}
/** A text the answer gave another name: "Bookkeeper" is now "Buchhalter". */
export interface Renamed {
  from: string;
  to: string;
}
export interface Turn {
  id: string;
  you: string;
  answer: string;
  /** Texts the answer names as neither in the profile nor in the person's words. */
  check: string[];
  /** What the change took away, in words. */
  removed: string[];
  /** What the change gave another name (the server tells; an older server or a kept conversation has none). */
  renamed: Renamed[];
  /** The answer changed the draft. */
  changed: boolean;
  /** Taken back: by undo, or because the draft was thrown away. */
  undone: boolean;
  /** Stored by a save. */
  saved: boolean;
}

export interface Chat {
  turns: Turn[];
  /** The text in the box. */
  box: string;
  /** The sections of the newest change as they were before it. */
  before: Record<string, unknown> | null;
  /** The message of a request that runs: kept, so that a reload does not lose it. */
  asking: string | null;
}

export const MAX_TURNS = 30;
export const MAX_SENT = 10;
export const MAX_MESSAGE = 4000;
export const NEAR_LIMIT = 3600;
export const UNDO_LIMIT = 200;
/** Milliseconds: a press on Send or Stop just after the other one appeared is the second click of a double click. */
export const pressGuard = { ms: 400 };

export const emptyChat: Chat = { turns: [], box: '', before: null, asking: null };

let counter = 0;
export const newTurnId = () => `t${Date.now().toString(36)}${(counter++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** The message goes back into the box: first, on a line of its own when something is there. */
export function putBack(box: string, message: string): string {
  return box.trim() === '' ? message : `${message}\n${box}`;
}

/** An answered message: kept, the oldest going when there are more than 30. */
export function addTurn(chat: Chat, turn: Turn, before: Record<string, unknown> | null): Chat {
  const turns = [...chat.turns, turn].slice(-MAX_TURNS);
  return { ...chat, turns, before: turn.changed ? before : chat.before, asking: null };
}

/** What the server is told of the conversation: the last ten turns. */
export const turnsForRequest = (chat: Chat) => chat.turns.slice(-MAX_SENT).map((t) => ({ you: t.you, answer: t.answer, undone: t.undone }));

/** The newest change's old sections, unless that change was taken back (the draft has them again). */
export function beforeForRequest(chat: Chat): Record<string, unknown> | null {
  const newest = [...chat.turns].reverse().find((t) => t.changed);
  return newest && !newest.undone ? chat.before : null;
}

interface DraftLike {
  now: unknown;
  undo: unknown[];
}

/**
 * While the draft lives, a change is undone when the content it made is neither the draft's now
 * nor among its undo steps (and back again when it is redone). That is the same as the content it
 * began from no longer standing before it, but typing after an undo puts that content back among
 * the steps, so the content the change made is the one to look for. A turn already saved, or whose
 * content is not known any more (after a reload), keeps what it says. Returns the same list
 * when nothing differs.
 */
export function reconcile(turns: Turn[], draft: DraftLike | undefined, froms: ReadonlyMap<string, Step>): Turn[] {
  if (!draft || draft.undo.length >= UNDO_LIMIT) return turns;
  let changed = false;
  const next = turns.map((t) => {
    const step = froms.get(t.id);
    if (!t.changed || !step) return t;
    const undone = draft.now !== step.after && !draft.undo.includes(step.after);
    if (undone === t.undone) return t;
    changed = true;
    return { ...t, undone };
  });
  return changed ? next : turns;
}

/** Whether Undo under this answer is offered: it is the newest step of the draft. */
export function canUndoTurn(turn: Turn, draft: DraftLike | undefined, froms: ReadonlyMap<string, Step>): boolean {
  const step = froms.get(turn.id);
  return !!draft && turn.changed && !turn.undone && !!step && draft.now === step.after && draft.undo[draft.undo.length - 1] === step.from;
}

/** The reason a save gives: a change from the conversation, not stored yet, is in it. */
export const saveReason = (turns: Turn[]): 'chat' | 'edit' => (turns.some((t) => t.changed && !t.undone && !t.saved) ? 'chat' : 'edit');

/** The changes that are in the draft now: what a save sends. */
export const inEffectIds = (turns: Turn[]): Set<string> => new Set(turns.filter((t) => t.changed && !t.undone).map((t) => t.id));

/** A save stored the draft: a change is saved as it is now, true when it is in what was stored, false when it was undone. */
export function markSaved(turns: Turn[], inEffect: ReadonlySet<string>): Turn[] {
  if (!turns.some((t) => t.changed && t.saved !== inEffect.has(t.id))) return turns;
  return turns.map((t) => (t.changed && t.saved !== inEffect.has(t.id) ? { ...t, saved: inEffect.has(t.id) } : t));
}

/** The draft was thrown away (Discard, Load the stored one): a change is there only when it was saved. */
export function afterThrownAway(turns: Turn[]): Turn[] {
  if (!turns.some((t) => t.changed && t.undone === t.saved)) return turns;
  return turns.map((t) => (t.changed && t.undone === t.saved ? { ...t, undone: !t.saved } : t));
}

/** Something else was stored and the draft begun anew (another tab, an earlier version put back): no change here is in the page now. */
export function afterReplaced(chat: Chat): Chat {
  const turns = chat.turns.some((t) => t.changed && !t.undone) ? chat.turns.map((t) => (t.changed && !t.undone ? { ...t, undone: true } : t)) : chat.turns;
  return turns === chat.turns && chat.before === null ? chat : { ...chat, turns, before: null };
}
