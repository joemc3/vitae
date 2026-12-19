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
  /** Changes that can be seen on the page but have no colour there (a site: LinkedIn, a location, an address). */
  unmarked: string[];
  /** What the answer wanted to change and the page does not show: it was left out. */
  notShown: string[];
  /** The answer changed the draft. */
  changed: boolean;
  /** Taken back: by undo, or because the draft was thrown away. */
  undone: boolean;
  /** Another text was stored since: the change may or may not be in the page now, it is not known. */
  replaced: boolean;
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
  /** The revision of the stored text the turns speak of. Missing in a conversation kept by an older page. */
  revision?: number;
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
export function addTurn(chat: Chat, turn: Turn, before: Record<string, unknown> | null, revision?: number): Chat {
  const turns = [...chat.turns, turn].slice(-MAX_TURNS);
  const next: Chat = { ...chat, turns, before: turn.changed ? before : chat.before, asking: null };
  if (revision !== undefined) next.revision = revision;
  return next;
}

/**
 * Our own save (or a stored text found to be ours) is stored at `revision`: the turns speak of it.
 * Said before the page reads the new text, so that it is never taken for somebody else's.
 */
export function rememberRevision(chat: Chat, revision: number): Chat {
  return chat.turns.length === 0 || chat.revision === revision ? chat : { ...chat, revision };
}

/**
 * The page has the stored text at `revision` and no draft. A conversation that spoke of an earlier
 * text no longer has its changes in the page: they are told undone and the old sections forgotten
 * (the caller forgets the undo steps). One kept by an older page has no number: nothing is told,
 * the number is taken. Returns the same chat when nothing differs.
 */
export function tellRevision(chat: Chat, revision: number): Chat {
  if (chat.turns.length === 0 || chat.revision === revision) return chat;
  if (chat.revision === undefined) return { ...chat, revision };
  if (revision < chat.revision) return chat;
  return afterReplaced(chat, revision);
}

/** What the server is told of the conversation: the last ten turns. */
export const turnsForRequest = (chat: Chat) => chat.turns.slice(-MAX_SENT).map((t) => ({ you: t.you, answer: t.answer, undone: t.undone }));

/** The newest change's old sections, unless that change was taken back (the draft has them again). */
export function beforeForRequest(chat: Chat): Record<string, unknown> | null {
  const newest = [...chat.turns].reverse().find((t) => t.changed);
  return newest && !newest.undone && !newest.replaced ? chat.before : null;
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
    if (!t.changed || !step || t.replaced) return t;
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
  return !!draft && turn.changed && !turn.undone && !turn.replaced && !!step && draft.now === step.after && draft.undo[draft.undo.length - 1] === step.from;
}

/** The reason a save gives: a change from the conversation, not stored yet, is in it. */
export const saveReason = (turns: Turn[]): 'chat' | 'edit' => (turns.some((t) => t.changed && !t.undone && !t.replaced && !t.saved) ? 'chat' : 'edit');

/** The changes that are in the draft now: what a save sends. */
export const inEffectIds = (turns: Turn[]): Set<string> => new Set(turns.filter((t) => t.changed && !t.undone && !t.replaced).map((t) => t.id));

/** A save stored the draft: a change is saved as it is now, true when it is in what was stored, false when it was undone. */
export function markSaved(turns: Turn[], inEffect: ReadonlySet<string>): Turn[] {
  const moves = (t: Turn) => t.changed && !t.replaced && t.saved !== inEffect.has(t.id);
  if (!turns.some(moves)) return turns;
  return turns.map((t) => (moves(t) ? { ...t, saved: inEffect.has(t.id) } : t));
}

/** The draft was thrown away (Discard, Load the stored one): a change is there only when it was saved. */
export function afterThrownAway(turns: Turn[]): Turn[] {
  const moves = (t: Turn) => t.changed && !t.replaced && t.undone === t.saved;
  if (!turns.some(moves)) return turns;
  return turns.map((t) => (moves(t) ? { ...t, undone: !t.saved } : t));
}

/**
 * Something else was stored and the draft begun anew (another tab, an earlier version put back, a new
 * making): no change here is in the page now. `revision` is the stored text that stands now, when known.
 */
export function afterReplaced(chat: Chat, revision?: number): Chat {
  const live = (t: Turn) => t.changed && !t.undone && !t.replaced;
  const turns = chat.turns.some(live) ? chat.turns.map((t) => (live(t) ? { ...t, replaced: true } : t)) : chat.turns;
  const same = turns === chat.turns && chat.before === null;
  const numbered = revision !== undefined && chat.turns.length > 0 && chat.revision !== revision;
  if (same && !numbered) return chat;
  return { ...chat, turns, before: null, ...(numbered ? { revision } : {}) };
}
