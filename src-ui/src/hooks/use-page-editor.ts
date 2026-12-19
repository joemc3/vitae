import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useDrafts } from '@/contexts/drafts-context';
import { useDraftView } from '@/hooks/use-draft-view';
import {
  addEntry, addField, addLine, endStep, fits, followText, getText, hasUnsaved, isDirty, isLinePath, itemOf, labelOf, locate, move, nearestText, placeOf,
  onlyOneText, pathOfLoc, placeAfterAnswer, redo, remove, sameContent, sameStructure, setSections, setText, settle, splitLine, startDraft, undo,
  type Base, type DraftState, type Focus, type OpResult, type Shape,
} from '@/components/page-editor/draft';
import { companiesOfHtml } from '@/components/page-editor/experience-rules';
import type { HeldEvent } from '@/components/page-editor/frame';
import { draftKey, type DraftKind } from '@/lib/draft-storage';
import { useChats } from '@/contexts/chats-context';
import { afterReplaced, afterThrownAway, inEffectIds, markSaved, rememberRevision, saveReason, tellRevision } from '@/lib/chat';

export const UNKNOWN =
  'The server did not answer, or failed: it is not known whether this was saved. Saving again is safe.';
const NOT_LOOKED_AT = 'What is stored could not be looked at. Your changes are still here, not saved. Try Save again.';

/** What the server holds of one page: the text and its revision. */
export interface Stored {
  content: unknown;
  revision: number;
}

/** What differs between a resume and a site: the calls, the shape, and what is done with an answer. */
export interface PageKind<R extends Stored> {
  kind: DraftKind;
  shape: Shape;
  /** The query key of the stored text. */
  contentKey: (id: string) => readonly unknown[];
  view: (id: string, content: unknown) => Promise<{ html: string }>;
  get: (id: string) => Promise<R>;
  save: (id: string, body: { revision: number; content: unknown; reason: 'edit' | 'chat' }) => Promise<R>;
  /** Whether the sentence of a 409 says the text was changed since the page was opened. Any other 409 is shown as it is, and the draft stays. */
  isConflict: (detail: string) => boolean;
  /** An answer (a save's, or a fresh look at what is stored) goes into the caches the page reads. */
  take: (queryClient: QueryClient, id: string, data: R) => Promise<void>;
  /** The row the page belongs to is asked for (after a 409 or a lost answer, whatever else is read). */
  askRow?: (queryClient: QueryClient, id: string) => void;
}

type Sent<R> =
  | { kind: 'ok'; data: R }
  | { kind: 'invalid'; detail: unknown }
  | { kind: 'conflict'; detail: string }
  | { kind: 'unknown' }
  | { kind: 'other'; message: string };

/** What putting an answer into the draft came to. */
export type Applied =
  | { ok: true; changed: boolean; before: unknown; after: unknown }
  | { ok: false; why: 'changed' | 'unreadable' };

export interface Problem {
  path: string;
  text: string;
}

/** Milliseconds; a test may shorten it. */
export const timing = { retryMs: 3000 };

// What a key or a press does is in the page before the next key can arrive: events of the frame's own
// document are not React's, so React would draw it later, and a fast key would meet the old page.
const atOnce = <T,>(fn: () => T): T => flushSync(fn);

const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

function reply(err: unknown) {
  const response = (err as { response?: { status?: number; data?: { detail?: unknown } } })?.response;
  return { response, status: response?.status, detail: response?.data?.detail };
}

const baseOf = (d: Stored): Base => ({ content: d.content, revision: d.revision });

/**
 * The draft of one page (a resume's or a site's) and everything done with it: typing, undo, saving
 * (also when an answer is lost, or somebody else saved), and asking for a new view of the page.
 * `shape` is the shape of this page when it is known (a site's depends on its theme).
 */
export function usePageEditor<R extends Stored>(kind: PageKind<R>, id: string, server: R | undefined, shape: Shape = kind.shape, viewKey?: string) {
  const key = draftKey(kind.kind, id);
  const contentKey = kind.contentKey(id);
  const allDrafts = useDrafts();
  const chats = useChats();
  const queryClient = useQueryClient();
  const draft = allDrafts.drafts[key];
  // A draft read from the tab's storage has the shape of every field: it takes this page's, when it is used.
  const drafts = useMemo(
    () => ({
      ...allDrafts,
      edit: (k: string, base: Base | null, fn: (s: DraftState) => DraftState) =>
        allDrafts.edit(k, base, (s) => fn(s.shape === shape ? s : { ...s, shape })),
    }),
    [allDrafts, shape]
  );

  const serverRef = useRef<R | undefined>(server);
  serverRef.current = server;
  const savingRef = useRef(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');
  const [problems, setProblems] = useState<Problem[]>([]);
  const [focusPath, setFocusPath] = useState<{ path: string; at?: number | 'end'; n: number } | null>(null);
  const [saved, setSaved] = useState(false);
  // An answer is being waited for: the page cannot be edited, and nothing else is done to the draft.
  const askingRef = useRef(false);
  const [asking, setAsking] = useState(false);
  /** Says whether the focus is in the panel beside the page: the cursor then does not go back to the page. */
  const focusGuard = useRef<(() => boolean) | null>(null);
  /** What a save that nobody answered was sent as, so that it goes again the same. */
  const sending = useRef<{ reason: 'edit' | 'chat'; ids: Set<string> } | null>(null);

  // Waiting for the new view after an operation: what is typed goes into the draft at `target`.
  const [holding, setHolding] = useState(false);
  // Holding with no text to type into: the page shown is not there yet (an answer's view), and it is dimmed.
  const [bare, setBare] = useState(false);
  const holdRef = useRef(false);
  const target = useRef<Focus | null>(null);
  // The text the cursor was in when an operation began: its real leave is not told again.
  const opLeft = useRef<string | null>(null);
  // Texts typed while holding: they are "changed" when left, though the cursor came in with them.
  const heldTexts = useRef(new Set<string>());
  const cursorPaths = useRef<string[]>([]);
  /** What the page shown says while a new one is awaited: the content as it was when the waiting began. */
  const shownWhile = useRef<unknown>(undefined);
  /** The page shown when an answer was put in (the one step made since): the index of a text in it still means that text. */
  const answeredFrom = useRef<unknown>(undefined);
  /** Contents after which nothing is left to settle: undo back to one of them is no change of a name. */
  const settledContents = useRef(new WeakSet<object>()).current;
  const isSettled = (c: unknown) => !!c && typeof c === 'object' && settledContents.has(c);
  const nowSettled = (c: unknown) => {
    if (c && typeof c === 'object') settledContents.add(c);
  };
  /** Ends the word an input method is in the middle of: a button acts on what is typed, the whole of it. */
  const finishWord = useRef<(() => void) | null>(null);
  const lastPath = useRef<string | null>(null);
  const [at, setAt] = useState<string | null>(null);
  const [inStrip, setInStrip] = useState(false);
  /** The page frame fills it: where the caret is in the text that has it. */
  const getCaret = useRef<(() => number | null) | null>(null);
  /** The html of the view that came while holding; holding ends when the frame has put it in the page. */
  const awaiting = useRef<string | null>(null);
  /** Per operation: the cursor before it (kept with the content it began from) and the target after it. */
  const cursorBefore = useRef(new WeakMap<object, Focus | null>()).current;
  const cursorAfter = useRef(new WeakMap<object, Focus | null>()).current;

  const current = useCallback(() => drafts.get(key)?.now ?? serverRef.current?.content, [drafts, key]);
  // The page shown is not the draft's (the indexes of its texts would not fit): nothing is typed into it.
  const viewRef = useRef<{ content: unknown; html?: string } | null>(null);
  const lockedNow = () => {
    const v = viewRef.current;
    const s = drafts.get(key);
    if (!v) return false;
    return s ? !sameStructure(shape, v.content, s.now) : !!serverRef.current && !same(v.content, serverRef.current.content);
  };
  const { view, error: viewError, ask, lastAsked, cursor, enter, leave, owe } = useDraftView(
    (c) => kind.view(id, c),
    current,
    draft?.now ?? server?.content,
    lockedNow,
    {
      active: () => holdRef.current,
      fits: (asked, now) => sameStructure(shape, asked, now),
      // The view is in the hook's hands; holding ends when the frame says it is in the page.
      taken: (html) => {
        if (viewRef.current?.html === html) endHold();
        else awaiting.current = html;
      },
    }
  );
  viewRef.current = view;
  // What a save stored, when its structure is not the draft's and the cursor was in a text: taken when it leaves.
  const takeLater = useRef<R | null>(null);

  /** A save (or the taking of what it stored) put another object in the draft's place: what a change made is now that one. */
  const swapNow = (fn: (s: DraftState) => DraftState): DraftState | undefined => {
    const prev = drafts.get(key)?.now;
    const next = drafts.edit(key, null, fn);
    if (prev !== undefined && next && next.now !== prev) {
      for (const step of chats.froms.values()) if (step.after === prev) step.after = next.now;
    }
    return next;
  };
  /** What was stored holds what was sent (a save that was answered, or found to be ours): its changes are saved as they are now. */
  const markSent = (revision: number) => {
    const ids = sending.current?.ids ?? inEffectIds(chats.now(key).turns);
    sending.current = null;
    chats.update(key, (c) => rememberRevision({ ...c, turns: markSaved(c.turns, ids) }, revision));
  };

  // On opening.
  const opened = useRef(false);
  const viewKeyRef = useRef(viewKey);
  useEffect(() => {
    if (opened.current || !server) return;
    opened.current = true;
    // The view asked for now is the one for this key.
    viewKeyRef.current = viewKey;
    ask();
  }, [server, ask, viewKey]);

  // Something that changes the picture without changing the text (the theme of the row, what the page prints): a new view.
  useEffect(() => {
    if (viewKeyRef.current === viewKey) return;
    viewKeyRef.current = viewKey;
    if (opened.current) ask();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewKey]);

  // What is stored changed (opened again, somebody else saved, our own save came back).
  useEffect(() => {
    if (!server || savingRef.current) return;
    const s = drafts.get(key);
    // No draft: what is stored may have changed since the page was asked for (another tab saved).
    if (!s && !same(server.content, lastAsked.current)) ask(server.content);
    // An answer older than what the draft began from is an old answer; the same revision says nothing new.
    if (!s || server.revision <= s.base.revision) return;
    const stored = baseOf(server);
    const rebase = (st: DraftState, now: unknown = st.now): DraftState => ({
      ...st, base: stored, now, unanswered: null, conflict: false,
    });
    if (!hasUnsaved(s)) {
      if (sameContent(shape, s.now, stored.content)) {
        drafts.edit(key, null, (st) => rebase(st));
        // The same text under another number: what the turns said still holds.
        chats.update(key, (c) => rememberRevision(c, stored.revision));
      } else {
        // A draft begun anew has no undo steps: what the turns began from is not known any more.
        chats.forgetSteps(key);
        chats.update(key, (c) => afterReplaced(c, stored.revision));
        const fresh = drafts.edit(key, null, () => startDraft(shape, stored));
        if (fresh) ask(fresh.now);
      }
    } else if (sameContent(shape, s.now, stored.content) || (s.unanswered !== null && sameContent(shape, s.unanswered, stored.content))) {
      // It was our own save.
      drafts.edit(key, null, (st) => rebase(st));
      markSent(stored.revision);
      setNotice((n) => (n === UNKNOWN ? '' : n));
    } else if (!s.conflict) {
      drafts.edit(key, null, (st) => ({ ...st, conflict: true }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [server]);

  // No draft, and the stored text is another one than the turns spoke of (a new making, another tab, a
  // page opened again): no change of the conversation is in the page. With a draft the rules above decide.
  const heldRevision = server?.revision;
  useEffect(() => {
    if (heldRevision === undefined || draft || savingRef.current) return;
    const c = chats.now(key);
    const next = tellRevision(c, heldRevision);
    if (next === c) return;
    if (next.turns !== c.turns || next.before !== c.before) chats.forgetSteps(key);
    chats.update(key, () => next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [heldRevision, !!draft]);

  const edit = useCallback(
    (fn: (s: DraftState) => DraftState) => {
      const base = serverRef.current ? baseOf(serverRef.current) : null;
      return drafts.edit(key, base, fn);
    },
    [drafts, key]
  );

  const onText = useCallback(
    (paths: string[], text: string) => {
      if (askingRef.current) return;
      atOnce(() => edit((s) => setText(s, paths, text, { time: Date.now() })));
    },
    [edit]
  );

  const onEnter = useCallback(
    (path: string, paths?: string[]) => {
      enter(path);
      cursorPaths.current = paths && paths.length ? paths : [path];
      lastPath.current = path;
      opLeft.current = null;
      if (!heldTexts.current.has(path)) nowSettled(current());
      setAt(path);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [enter, current]
  );

  const onLeave = useCallback(
    (path: string, changed: boolean, paths?: string[]) => {
      // An operation has already left this text: it was settled and the new view asked for then.
      if (opLeft.current === path) {
        opLeft.current = null;
        drafts.edit(key, null, endStep);
        return;
      }
      const was = heldTexts.current.delete(path);
      const did = changed || was;
      drafts.edit(key, null, (st) => {
        const ended = endStep(st);
        return did ? settle(ended, paths && paths.length ? paths : [path]) : ended;
      });
      if (!holdRef.current) setAt(null);
      const asked = leave();
      if (takeLater.current) {
        // Only when the cursor has gone out of the page, not into the next text: the page is locked
        // until its new view is there, and what is typed in the next text would be lost.
        setTimeout(() => {
          const later = takeLater.current;
          if (!later || cursor.current) return;
          takeLater.current = null;
          const s = drafts.get(key);
          if (!s || isDirty(s) || s.base.revision !== later.revision) return;
          // Only blanks differed: now the stored content, and its page.
          const next = swapNow((st) => ({ ...st, now: later.content }));
          ask(next?.now);
        }, 0);
      }
      if (asked) return;
      if (did && shape.redraw(path.split('.'))) ask();
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [drafts, key, shape, ask, leave, cursor]
  );

  const endHold = () => {
    awaiting.current = null;
    holdRef.current = false;
    setHolding(false);
    setBare(false);
    opLeft.current = null;
    const t = target.current;
    target.current = null;
    if (!t || focusGuard.current?.()) {
      // The text the cursor was in is gone (a section was removed).
      setAt(null);
      return;
    }
    setFocusPath((f) => ({ path: t.path, at: t.at, n: (f?.n ?? 0) + 1 }));
  };

  /** The frame says the page `html` is in the document: only then the cursor goes to its place. */
  const onDrawn = (html: string) => {
    if (awaiting.current === null || awaiting.current !== html) return;
    // What was typed since the page was asked for is not in it: it is asked for again at the next leave.
    if (viewRef.current && !same(viewRef.current.content, current())) owe();
    endHold();
  };

  const beginHold = (focus: Focus | null) => {
    // A view that came for the step before this one ends nothing: the page is still not the draft's.
    awaiting.current = null;
    // A heading over several positions is typed into all of them, at their new places.
    const now = drafts.get(key)?.now;
    target.current = focus && now !== undefined && shape.sharedPaths ? { ...focus, paths: shape.sharedPaths(now, focus.path) } : focus;
    holdRef.current = true;
    setHolding(true);
    setBare(!focus);
    if (focus) {
      lastPath.current = focus.path;
      setAt(focus.path);
    }
  };

  const stepBy = useCallback(
    (fn: (s: DraftState) => DraftState, which: 'before' | 'after', toPage = true) => {
      const before = drafts.get(key)?.now;
      const s = drafts.edit(key, null, fn);
      if (!s) return;
      // What was typed while holding is part of what the step undoes.
      heldTexts.current.clear();
      const unsettled = !isSettled(s.now);
      if (before !== undefined && (!sameStructure(shape, before, s.now) || !onlyOneText(before, s.now))) {
        // The indexes of the page shown no longer fit: wait for the new one, typing into the draft.
        // An operation remembers the cursor before it and the target after it; else the same text, or the nearest.
        const logged = (which === 'before' ? cursorBefore : cursorAfter).get(s.now as object);
        let t: Focus | null = toPage && logged && getText(s.now, logged.path) !== undefined ? logged : null;
        if (!t && toPage) {
          const from = target.current?.path ?? cursor.current?.path ?? lastPath.current;
          const p = from ? followText(shape, before, s.now, from) : null;
          t = p ? { path: p, at: 'end' } : null;
        }
        opLeft.current = cursor.current?.path ?? opLeft.current;
        cursor.current = null;
        if (!holdRef.current) shownWhile.current = before;
        beginHold(t);
      } else if (toPage && cursor.current) {
        // The cursor's text as it now stands is what it came in with: the record is made anew.
        const p = cursor.current.path;
        // Half of a typed name is still a typed name: it is settled when it is left.
        // Only where the undo changed this very text: another one's undo says nothing about this name.
        if (unsettled && getText(before, p) !== getText(s.now, p)) heldTexts.current.add(p);
        setFocusPath((f) => ({ path: p, at: getCaret.current?.() ?? 'end', n: (f?.n ?? 0) + 1 }));
      }
      ask(s.now);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [drafts, key, ask, shape]
  );
  const onUndo = useCallback(() => {
    if (askingRef.current) return;
    finishWord.current?.();
    atOnce(() => stepBy(undo, 'before'));
  }, [stepBy]);
  const onRedo = useCallback(() => {
    if (askingRef.current) return;
    finishWord.current?.();
    atOnce(() => stepBy(redo, 'after'));
  }, [stepBy]);
  /** Undo under an answer: the cursor does not go into the page, it stays where the person is. */
  const undoChange = useCallback(() => {
    if (askingRef.current) return;
    finishWord.current?.();
    atOnce(() => stepBy(undo, 'before', false));
  }, [stepBy]);

  // --- adding, moving, removing, and typing while the new view is on its way ---------------------

  // The text the cursor is in is left by the operation: its typing ends and what follows from it is settled.
  const leaveCursor = () => {
    const c = cursor.current;
    const s = drafts.get(key);
    if (!c || !s) {
      drafts.edit(key, null, endStep);
      return;
    }
    const changed = (getText(s.now, c.path) ?? '') !== c.original || heldTexts.current.has(c.path);
    heldTexts.current.delete(c.path);
    drafts.edit(key, null, (st) => {
      const ended = endStep(st);
      return changed ? settle(ended, cursorPaths.current.length ? cursorPaths.current : [c.path]) : ended;
    });
    opLeft.current = c.path;
    cursor.current = null;
  };

  const operate = (fn: (s: DraftState) => OpResult): boolean => {
    if (askingRef.current) return false;
    finishWord.current?.();
    return atOnce(() => operation(fn));
  };


  // What was typed while holding is left: it is settled, and the text is no longer the target's.
  const settleHeld = () => {
    const held = target.current;
    if (held && heldTexts.current.delete(held.path)) {
      drafts.edit(key, null, (st) => settle(endStep(st), held.paths ?? [held.path]));
    }
  };

  const operation = (fn: (s: DraftState) => OpResult, waiting = false, noCursor = false): boolean => {
    if (holdRef.current) return false;
    leaveCursor();
    settleHeld();
    let from: DraftState | undefined;
    let result: OpResult | undefined;
    const cursorWas = noCursor ? null : cursorFor();
    const next = edit((s) => {
      from = s;
      result = fn(s);
      return result.state;
    });
    if (!next || !result) return false;
    const focus = (result as OpResult).focus;
    if (next === from) {
      // Nothing changed (a field that is there is only gone to).
      if (focus) setFocusPath((f) => ({ path: focus.path, at: focus.at, n: (f?.n ?? 0) + 1 }));
      return false;
    }
    if (from && typeof from.now === 'object' && from.now) cursorBefore.set(from.now, cursorWas);
    if (typeof next.now === 'object' && next.now) cursorAfter.set(next.now, focus);
    nowSettled(next.now);
    if (!waiting) shownWhile.current = from?.now;
    beginHold(focus);
    ask(next.now);
    return true;
  };

  const caretNow = (): number | 'end' => getCaret.current?.() ?? 'end';
  const where = at ?? (inStrip ? lastPath.current : null);
  const cursorFor = (): Focus | null => (where ? { path: where, at: caretNow() } : null);

  const grouped = Object.entries(shape.sections).find(([, sec]) => sec.grouping);
  const groupingOf = (section: string) => shape.sections[section]?.grouping;
  const groups = useMemo(
    () => (view && grouped ? companiesOfHtml(view.html, grouped[1].grouping?.attribute) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [view?.html]
  );
  const groupOf = (index: number) => groups.findIndex((g) => g.includes(index));

  const ops = {
    addBelow: (item: string) => operate((s) => (isLinePath(shape, item) ? addLine(s, item) : addEntry(s, item))),
    moveItem: (item: string, dir: -1 | 1) => operate((s) => move(s, item, dir, cursorFor())),
    remove: (item: string) => operate((s) => remove(s, item)),
    addField: (path: string, field: string) => operate((s) => addField(s, path, field)),
    moveGroup: (section: string, index: number, dir: -1 | 1) =>
      operate((s) => groupingOf(section)?.move(s, groups, groupOf(index), dir, cursorFor()) ?? { state: s, focus: null }),
    addGroup: (section: string, index: number) =>
      operate((s) => groupingOf(section)?.addGroup(s, groups, groupOf(index)) ?? { state: s, focus: null }),
    addToGroup: (section: string, entryPath: string) =>
      operate((s) => groupingOf(section)?.addToGroup(s, groups, entryPath) ?? { state: s, focus: null }),
  };

  // Waiting and the view cannot be had: it is tried again by itself while that lasts.
  useEffect(() => {
    if (!holding || !viewError) return;
    const timer = setTimeout(() => ask(), timing.retryMs);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [holding, viewError]);

  const onSplit = (path: string, start: number, end: number) => void operate((s) => splitLine(s, path, start, end));
  const onRemoveLine = (path: string) => void operate((s) => remove(s, path));
  const onAdd = (section: string) => void operate((s) => addEntry(s, section));
  const onMove = (path: string, dir: -1 | 1, caret?: number | 'end') => {
    const item = itemOf(shape, path);
    const w = item ? locate(shape, item) : null;
    if (!item || !w || w.kind === 'section') return;
    const cur: Focus = { path, at: caret ?? 'end' };
    if (w.kind === 'entry' && groupingOf(w.section)) {
      void operate((s) => groupingOf(w.section)?.move(s, groups, groupOf(w.index), dir, cur) ?? { state: s, focus: null });
    } else void operate((s) => move(s, item, dir, cur));
  };

  // An operation of the held typing (Enter, Backspace in an empty line): the draft changes structure again.
  const operateHeld = (fn: (s: DraftState) => OpResult) => {
    if (askingRef.current) return;
    holdRef.current = false;
    if (!operation(fn, true)) holdRef.current = true;
  };

  // Typing, deleting and Enter while the page shown is not the draft's: into the draft, at the target.
  const onHeld = (e: HeldEvent) => atOnce(() => held(e));

  const held = (e: HeldEvent) => {
    // While an answer is awaited nothing is typed, however it got here (the strip passes held typing on too).
    if (askingRef.current) return;
    let t = target.current;
    // There may be no draft (it was discarded meanwhile): then what is stored is where the text goes.
    const nowC = current();
    if (!t || nowC === undefined) return;
    if (getText(nowC, t.path) === undefined) {
      // The place is gone: the text goes to the nearest one, and is never dropped.
      const near = nearestText(shape, nowC, t.path);
      if (!near) return;
      t = { path: near, at: 'end', paths: shape.sharedPaths?.(nowC, near) };
      target.current = t;
    }
    const text = getText(nowC, t.path) as string;
    const tt = t;
    const caret = tt.at === 'end' ? text.length : Math.min(tt.at, text.length);
    const put = (next: string, to: number) => {
      edit((s) => setText(s, tt.paths ?? [tt.path], next, { time: Date.now() }));
      heldTexts.current.add(tt.path);
      target.current = { path: tt.path, at: to, paths: tt.paths };
    };
    if (e.kind === 'caret') {
      let to = e.to === 'start' ? 0 : e.to === 'end' ? text.length : e.to === 'left' ? Math.max(0, caret - 1) : Math.min(text.length, caret + 1);
      // Never between the two halves of one character.
      if (to > 0 && to < text.length && /[\udc00-\udfff]/.test(text[to]) && /[\ud800-\udbff]/.test(text[to - 1])) to += e.to === 'left' ? -1 : 1;
      target.current = { ...tt, at: to };
    } else if (e.kind === 'insert') {
      put(text.slice(0, caret) + e.text + text.slice(caret), caret + e.text.length);
    } else if (e.kind === 'back') {
      if (caret === 0) {
        if (text === '' && !e.repeat && isLinePath(shape, tt.path)) {
          // The line is removed: the draft changes structure again, and the view is asked for again.
          operateHeld((s) => remove(s, tt.path));
        }
        return;
      }
      let from = caret - 1;
      if (e.word) {
        while (from > 0 && /\s/.test(text[from - 1] ?? '')) from--;
        while (from > 0 && !/\s/.test(text[from - 1] ?? '')) from--;
      } else if (from > 0 && /[\udc00-\udfff]/.test(text[from] ?? '') && /[\ud800-\udbff]/.test(text[from - 1] ?? '')) from--;
      put(text.slice(0, from) + text.slice(caret), from);
    } else if (e.kind === 'forward') {
      if (caret >= text.length) return;
      let to = caret;
      if (e.word) {
        while (to < text.length && /\s/.test(text[to])) to++;
        while (to < text.length && !/\s/.test(text[to])) to++;
      } else {
        to = caret + 1;
        if (/[\ud800-\udbff]/.test(text[caret] ?? '') && /[\udc00-\udfff]/.test(text[caret + 1] ?? '')) to++;
      }
      put(text.slice(0, caret) + text.slice(to), caret);
    } else {
      operateHeld((s) => splitLine(s, tt.path, caret, caret));
    }
  };

  /**
   * A press on a text of the page shown while the new one is awaited: the cursor is meant to be there,
   * so what is typed goes there from now on. Where that text is in the draft has to be certain.
   */
  const onHeldPress = (path: string, atWhere: number | 'end', viaFocus = false): boolean =>
    atOnce(() => {
      if (askingRef.current) return false;
      // A text that took the focus without a press (Tab) counts only when nothing is typed into yet.
      if (viaFocus && target.current) return false;
      const now = current();
      const shown = shownWhile.current;
      if (!holdRef.current || now === undefined || shown === undefined) return false;
      let place = placeOf(shape, shown, now, path);
      let at = atWhere;
      // The same structure: the index means the same text, though its words are another by now
      // (an answer changed them); the text under the pointer is an old one, so the caret goes to the end.
      if (!place && answeredFrom.current === shown && placeAfterAnswer(shape, shown, now, path)) {
        place = path;
        at = 'end';
      }
      if (!place) return false;
      const t = target.current;
      if (t?.path !== place) {
        drafts.edit(key, null, endStep);
        if (t && heldTexts.current.delete(t.path)) {
          const settled = drafts.edit(key, null, (st) => settle(st, t.paths ?? [t.path]));
          if (settled && shape.redraw(t.path.split('.'))) ask(settled.now);
        }
      }
      const after = drafts.get(key)?.now ?? now;
      target.current = { path: place, at, paths: shape.sharedPaths?.(after, place) };
      lastPath.current = place;
      setAt(place);
      setBare(false);
      return true;
    });

  // --- the conversation beside the page ----------------------------------------------------------

  /**
   * A request begins: the word an input method is in ends, the cursor's text is left and settled
   * (as an operation or a save does), and the page is frozen. Gives the content of this moment.
   */
  const beginAsking = (): unknown => {
    finishWord.current?.();
    const before = drafts.get(key)?.now;
    leaveCursor();
    settleHeld();
    const after = drafts.get(key)?.now;
    askingRef.current = true;
    setAsking(true);
    // A settled name may change the picture: the view is asked for again, and held while the page is frozen.
    if (after !== undefined && after !== before) ask(after);
    return current();
  };

  const endAsking = () => {
    askingRef.current = false;
    setAsking(false);
  };

  /**
   * Puts an answer's sections into the draft as ONE step, when the draft still is what was asked
   * about and the sections fit. The page is held until its new view is there; the cursor is
   * nowhere in the page, so the focus stays where the person is.
   */
  const applyChange = (sections: Record<string, unknown>, askedOf: unknown): Applied => {
    const now = current();
    if (now === undefined || !sameContent(shape, now, askedOf)) return { ok: false, why: 'changed' };
    for (const [name, value] of Object.entries(sections)) {
      if (!shape.sections[name]) return { ok: false, why: 'unreadable' };
      if (value !== null && !fits(shape, { [name]: value })) return { ok: false, why: 'unreadable' };
    }
    // A view for an earlier step may still be awaited: the answer goes the way a held Enter goes.
    const wasHolding = holdRef.current;
    holdRef.current = false;
    const changed = atOnce(() => operation((s) => ({ state: setSections(s, sections), focus: null }), wasHolding, true));
    if (wasHolding && !changed) holdRef.current = true;
    answeredFrom.current = changed && !wasHolding ? shownWhile.current : undefined;
    return { ok: true, changed, before: now, after: drafts.get(key)?.now ?? now };
  };

  /** The panel took the focus while a view is awaited: what was typed is settled and the cursor is let go. */
  const releaseCursor = () => {
    if (!holdRef.current || !target.current) return;
    const before = drafts.get(key)?.now;
    settleHeld();
    const after = drafts.get(key)?.now;
    target.current = null;
    setAt(null);
    setBare(true);
    if (after !== before && after !== undefined) ask(after);
  };

  const returnToText = () => {
    const p = lastPath.current;
    if (p) setFocusPath((f) => ({ path: p, at: 'end', n: (f?.n ?? 0) + 1 }));
  };

  const clearSaying = () => {
    setNotice('');
    setProblems([]);
  };

  const discard = useCallback(() => {
    if (askingRef.current) return;
    const had = drafts.get(key)?.unanswered != null;
    drafts.forget(key);
    chats.forgetSteps(key);
    chats.update(key, (c) => ({ ...c, turns: afterThrownAway(c.turns) }));
    clearSaying();
    // A save nobody answered may have been written: look at what is stored.
    if (had) void queryClient.invalidateQueries({ queryKey: contentKey });
    if (serverRef.current) ask(serverRef.current.content);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drafts, key, ask, queryClient]);

  // What is stored now; null (with a sentence said) when it cannot be looked at.
  const fetchStored = useCallback(async (): Promise<R | null> => {
    try {
      const data = await kind.get(id);
      return data;
    } catch (err) {
      const { status, detail } = reply(err);
      setNotice(status === 409 && typeof detail === 'string' ? detail : NOT_LOOKED_AT);
      return null;
    }
  }, [id, kind]);

  const send = useCallback(
    async (revision: number, content: unknown, reason: 'edit' | 'chat'): Promise<Sent<R>> => {
      try {
        const data = await kind.save(id, { revision, content, reason });
        return { kind: 'ok', data };
      } catch (err) {
        const { response, status, detail } = reply(err);
        if (!response || (status ?? 0) >= 500) return { kind: 'unknown' };
        if (status === 401) return { kind: 'other', message: 'You are signed out, so this was not saved. Your changes are kept here. Sign in again.' };
        if (status === 422) return { kind: 'invalid', detail };
        if (status === 409) return { kind: 'conflict', detail: typeof detail === 'string' ? detail : '' };
        return { kind: 'other', message: typeof detail === 'string' && detail ? detail : 'This could not be saved.' };
      }
    },
    [id, kind]
  );

  const putStored = useCallback(
    (data: R) => kind.take(queryClient, id, data),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [queryClient, id]
  );

  const showProblems = useCallback(
    (detail: unknown) => {
      const list = (Array.isArray(detail) ? detail : []).filter(
        (p): p is { loc: (string | number)[]; msg: string } =>
          !!p && typeof p === 'object' && Array.isArray((p as { loc?: unknown }).loc) && typeof (p as { msg?: unknown }).msg === 'string'
      );
      const found = list.map((p) => {
        const path = pathOfLoc(shape, p.loc);
        return { path, text: `${labelOf(shape, path)}: ${p.msg}` };
      });
      if (found.length === 0) {
        setNotice(typeof detail === 'string' && detail ? detail : 'This could not be saved.');
        return;
      }
      setProblems(found);
      setFocusPath((f) => ({ path: found[0].path, n: (f?.n ?? 0) + 1 }));
    },
    [shape]
  );

  // `instead`: the draft is saved over what is stored now (the stored one stays as an earlier version).
  // Save with the cursor still in a text: what follows from a typed name belongs to what is saved.
  const settleNow = () => {
    const c = cursor.current;
    const t = target.current;
    const s = drafts.get(key);
    if (!s) return;
    let path: string | null = null;
    let paths: string[] = [];
    if (holdRef.current && t) {
      if (heldTexts.current.has(t.path)) [path, paths] = [t.path, t.paths ?? [t.path]];
    } else if (c && ((getText(s.now, c.path) ?? '') !== c.original || heldTexts.current.has(c.path))) {
      [path, paths] = [c.path, cursorPaths.current.length ? cursorPaths.current : [c.path]];
    }
    if (!path) return;
    const before = s.now;
    const next = drafts.edit(key, null, (st) => settle(endStep(st), paths));
    nowSettled(next?.now);
    // The page is asked for now, and shown when the cursor leaves.
    if (next && next.now !== before && shape.redraw(path.split('.'))) ask(next.now);
  };

  const save = useCallback(
    async (instead = false) => {
      if (savingRef.current || askingRef.current || !drafts.get(key)) return;
      finishWord.current?.();
      settleNow();
      savingRef.current = true;
      setSaving(true);
      clearSaying();
      try {
        await queryClient.cancelQueries({ queryKey: contentKey });
        if (instead) {
          const fresh = await fetchStored();
          if (!fresh) return;
          await putStored(fresh);
          drafts.edit(key, null, (st) => ({ ...st, base: baseOf(fresh), unanswered: null, conflict: false }));
        }
        for (let round = 0; round < 4; round++) {
          const s = drafts.get(key);
          if (!s) break;
          // The earlier save nobody answered goes again exactly as it was; then what was typed since.
          const resend = s.unanswered !== null;
          if (!resend && !isDirty(s)) break;
          const sent = resend ? s.unanswered : s.now;
          if (!resend) drafts.edit(key, null, (st) => ({ ...st, unanswered: sent }));
          // The reason says whether a change from the conversation is in what is sent; a save that is sent again goes the same.
          if (!resend || !sending.current) {
            const turns = chats.now(key).turns;
            sending.current = { reason: saveReason(turns), ids: inEffectIds(turns) };
          }
          const result = await send(s.base.revision, sent, sending.current.reason);

          if (result.kind === 'ok') {
            const data = result.data;
            const typedSince = drafts.get(key)?.now !== sent;
            // The cursor is in a text and the stored content has another structure (blank lines went):
            // the page stays as it is under the cursor, and the stored content is taken when it leaves.
            // Also while holding: the line the cursor goes to may not be in what is stored (blank lines go).
            const holdBack = !typedSince && (!!cursor.current || holdRef.current) && !sameStructure(shape, data.content, sent);
            takeLater.current = holdBack ? data : null;
            // Said before the page reads what was stored: it is our own, and no turn is told undone for it.
            chats.update(key, (c) => rememberRevision(c, data.revision));
            swapNow((st) => ({
              ...st, base: baseOf(data), now: st.now === sent && !holdBack ? data.content : st.now, unanswered: null, conflict: false,
            }));
            await putStored(data);
            markSent(data.revision);
            setSaved(true);
            if (!holdBack && !same(data.content, sent)) {
              const now = drafts.get(key)?.now;
              if (now !== undefined) ask(now);
            }
            // Only a save that was sent again is followed by what was typed since; otherwise that is the next Save.
            if (resend && typedSince) continue;
            break;
          }
          if (result.kind === 'unknown') {
            kind.askRow?.(queryClient, id);
            setNotice(UNKNOWN);
            return;
          }
          if (result.kind === 'invalid') {
            sending.current = null;
            drafts.edit(key, null, (st) => ({ ...st, unanswered: null }));
            if (resend) continue;
            showProblems(result.detail);
            return;
          }
          if (result.kind === 'other') {
            sending.current = null;
            drafts.edit(key, null, (st) => ({ ...st, unanswered: null }));
            setNotice(result.message);
            return;
          }
          // 409: somebody else saved, or the page is being made or published: said as it is, the draft stays.
          kind.askRow?.(queryClient, id);
          if (!kind.isConflict(result.detail)) {
            drafts.edit(key, null, (st) => ({ ...st, unanswered: null }));
            setNotice(result.detail || 'This could not be saved.');
            return;
          }
          const fresh = await fetchStored();
          if (!fresh) return;
          await putStored(fresh);
          const now = drafts.get(key);
          if (
            !now ||
            sameContent(shape, now.now, fresh.content) ||
            sameContent(shape, sent, fresh.content) ||
            (now.unanswered !== null && sameContent(shape, now.unanswered, fresh.content))
          ) {
            // It was our own: go on from what is stored.
            chats.update(key, (c) => rememberRevision(c, fresh.revision));
            swapNow((st) => ({
              ...st, base: baseOf(fresh), now: st.now === sent ? fresh.content : st.now, unanswered: null, conflict: false,
            }));
            markSent(fresh.revision);
            continue;
          }
          drafts.edit(key, null, (st) => ({ ...st, unanswered: null, conflict: true }));
          return;
        }
      } finally {
        savingRef.current = false;
        setSaving(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [drafts, chats, key, queryClient, fetchStored, putStored, send, showProblems, ask, shape]
  );

  // The stored one replaces the draft (the person was asked first).
  const loadStored = useCallback(async () => {
    if (askingRef.current) return;
    const fresh = await fetchStored();
    if (!fresh) return;
    await putStored(fresh);
    drafts.forget(key);
    chats.forgetSteps(key);
    // Somebody else's text (another tab, a new making) may not even have what was saved here before.
    chats.update(key, (c) => tellRevision({ ...c, turns: afterThrownAway(c.turns) }, fresh.revision));
    clearSaying();
    ask(fresh.content);
  }, [drafts, chats, key, fetchStored, putStored, ask]);

  return {
    draft,
    content: draft?.now ?? server?.content,
    // Nothing is typed into a page that is not the draft's: its indexes would not fit.
    holding,
    bare,
    asking,
    /** The revision of the stored text the draft began from (or the stored one). */
    revision: draft?.base.revision ?? server?.revision,
    beginAsking, endAsking, applyChange, releaseCursor, undoChange, focusGuard,
    where,
    groups,
    ops,
    onSplit, onRemoveLine, onMove, onAdd, onHeld, onHeldPress, onDrawn,
    getCaret,
    finishWord,
    setInStrip,
    returnToText,
    locked: !!view && (draft ? !sameStructure(shape, view.content, draft.now) : !!server && !same(view.content, server.content)),
    shape,
    dirty: !!draft && isDirty(draft),
    unsaved: !!draft && hasUnsaved(draft),
    canUndo: !!draft && draft.undo.length > 0,
    canRedo: !!draft && draft.redo.length > 0,
    conflict: !!draft?.conflict,
    saving,
    saved,
    // Not during a save: the request is on its way, which is not a lost answer.
    notice: notice || (draft?.unanswered != null && !saving ? UNKNOWN : ''),
    problems,
    focusPath,
    view,
    viewError,
    ask,
    onEnter,
    onText, onLeave, onUndo, onRedo,
    discard, save, loadStored, setNotice,
  };
}
