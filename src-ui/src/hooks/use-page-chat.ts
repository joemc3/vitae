import { useCallback, useEffect, useRef, useState } from 'react';
import * as api from '@/services/api';
import { useChats } from '@/contexts/chats-context';
import { useDrafts } from '@/contexts/drafts-context';
import { useApiKeyStatuses } from '@/hooks/use-settings';
import { UNREADABLE, type useResumeEditor } from '@/hooks/use-resume-editor';
import type { useSiteEditor } from '@/hooks/use-site-editor';
import { changesBetween } from '@/components/page-editor/changes';
import { draftKey, type DraftKind } from '@/lib/draft-storage';
import {
  MAX_MESSAGE, addTurn, beforeForRequest, canUndoTurn, newTurnId, putBack, reconcile, turnsForRequest, type Renamed, type Turn,
} from '@/lib/chat';

type Editor = ReturnType<typeof useResumeEditor> | ReturnType<typeof useSiteEditor>;

const LOST = 'The request was not sent. Nothing was changed.';

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** A turn as the panel shows it. */
export interface TurnView extends Turn {
  /** Undo is offered under it: it is the newest step of the draft. */
  canUndo: boolean;
  /** Its change is the one tinted now: Show it has something to show. */
  canShow: boolean;
}

export interface ChatModels {
  state: 'loading' | 'none' | 'ready';
  options: { provider: string; label: string }[];
  /** The provider that answers; '' when several are set up and none is chosen. */
  provider: string;
  choose: (provider: string) => void;
}

/** The models as on the Profile page: one is taken by itself, several give a choice kept for the tab's session. */
export function useChatModels(): ChatModels {
  const { data, isLoading } = useApiKeyStatuses();
  const chats = useChats();
  const options = (data ?? []).filter((s) => s.is_set && s.selected_model).map((s) => ({ provider: s.provider, label: `${s.selected_model} (${s.provider})` }));
  const chosen = options.some((o) => o.provider === chats.provider) ? chats.provider : '';
  const provider = chosen || (options.length === 1 ? options[0].provider : '');
  return { state: isLoading ? 'loading' : options.length === 0 ? 'none' : 'ready', options, provider, choose: chats.setProvider };
}

/** The call that asks the server; it gives back what stops the request. */
export type RefineCall = (
  id: string,
  body: { provider: string; message: string; content: unknown; turns: { you: string; answer: string; undone: boolean }[]; before: Record<string, unknown> | null },
  onEvent: (event: string, payload: Record<string, unknown>) => void,
  onError: (error: string) => void
) => () => void;

export interface PageChatOptions {
  kind: DraftKind;
  id: string;
  editor: Editor;
  provider: string;
  /** The panel stands beside the page: after an answer the page goes to the first changed place. */
  beside: boolean;
  call: RefineCall;
  /** Said when an answer comes too late: the page was changed meanwhile. */
  changedMeanwhile: string;
  /** The page is being made anew: a request that runs ends, and an answer that comes is not put in. */
  blocked?: boolean;
}

/**
 * The conversation beside one page (a resume or a site). A request lives only as long as the page: leaving
 * it, Stop and an error give the message back to the box and make no turn. An answer is put into the draft
 * by the editor.
 */
export function usePageChat({ kind, id, editor, provider, beside, call, changedMeanwhile, blocked = false }: PageChatOptions) {
  const key = draftKey(kind, id);
  const chats = useChats();
  const drafts = useDrafts();
  const chat = chats.chat(key);
  const draft = drafts.drafts[key];

  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [tint, setTint] = useState<{ after: unknown; paths: string[]; id: string } | null>(null);
  const run = useRef(0);
  const stopper = useRef<(() => void) | null>(null);
  const live = useRef<{ message: string } | null>(null);
  const reveal = useRef<((onlyIfNoneSeen: boolean) => void) | null>(null);
  const chatsRef = useRef(chats);
  chatsRef.current = chats;
  const editorRef = useRef(editor);
  editorRef.current = editor;
  const blockedRef = useRef(blocked);
  blockedRef.current = blocked;
  const callRef = useRef(call);
  callRef.current = call;

  // What each change began from is told against the draft's undo steps, in one place.
  useEffect(() => {
    const turns = chatsRef.current.now(key).turns;
    const next = reconcile(turns, draft, chatsRef.current.froms);
    if (next !== turns) chatsRef.current.update(key, (c) => ({ ...c, turns: next }));
  }, [draft, chat.turns, key]);

  // The tint belongs to the content the change made: anything that makes another one ends it.
  useEffect(() => {
    if (tint && editor.content !== tint.after) setTint(null);
  }, [tint, editor.content]);
  const tinted = tint && editor.content === tint.after ? { paths: tint.paths, id: tint.id } : null;

  // After an answer the page goes to the first changed place when none can be seen (where the panel stands beside it).
  const showing = tinted && !editor.holding && !editor.locked ? tinted : null;
  useEffect(() => {
    if (showing && beside) reveal.current?.(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showing?.paths]);

  const giveBack = useCallback(
    (message: string) => chatsRef.current.update(key, (c) => ({ ...c, box: putBack(c.box, message), asking: null })),
    [key]
  );

  const finish = useCallback(() => {
    // Nothing more is heard of this request: a connection that breaks now gives nothing back.
    run.current += 1;
    live.current = null;
    stopper.current = null;
    editorRef.current.endAsking();
    setPending(null);
  }, []);

  const stop = useCallback(() => {
    const l = live.current;
    if (!l) return;
    run.current += 1;
    stopper.current?.();
    giveBack(l.message);
    finish();
  }, [finish, giveBack]);

  // Leaving the page ends the request, and the message goes back into the box.
  useEffect(
    () => () => {
      const l = live.current;
      if (!l) return;
      run.current += 1;
      stopper.current?.();
      live.current = null;
      chatsRef.current.update(key, (c) => ({ ...c, box: putBack(c.box, l.message), asking: null }));
    },
    [key]
  );

  // The page is made anew meanwhile (another tab): nothing of this request is put in, whichever news comes first.
  useEffect(() => {
    const l = live.current;
    if (!blocked || !l) return;
    run.current += 1;
    stopper.current?.();
    giveBack(l.message);
    setError(changedMeanwhile);
    finish();
  }, [blocked, giveBack, finish, changedMeanwhile]);

  const running = pending !== null;
  const box = chat.box;
  const setBox = useCallback(
    (text: string) => {
      setError('');
      chatsRef.current.update(key, (c) => (c.box === text ? c : { ...c, box: text }));
    },
    [key]
  );

  const whyNot = editor.saving
    ? 'A save is running. Send your message when it is done.'
    : !editor.view || editor.content === undefined
      ? 'The page is not loaded yet.'
      : box.length > MAX_MESSAGE
        ? `The message is longer than ${MAX_MESSAGE.toLocaleString('en-US')} characters.`
        : '';
  const canSend = !running && !blocked && !whyNot && !!provider && box.trim() !== '';

  const send = useCallback(() => {
    if (live.current || !canSend) return;
    const message = box.trim();
    const shape = editor.shape;
    const asked = editor.beginAsking();
    setError('');
    setTint(null);
    live.current = { message };
    chats.update(key, (c) => ({ ...c, box: '', asking: message }));
    setPending(message);
    const mine = ++run.current;
    const now = chats.now(key);
    const body = {
      provider,
      message,
      content: asked,
      turns: turnsForRequest(now),
      before: beforeForRequest(now),
    };
    const fail = (text: string) => {
      if (mine !== run.current) return;
      giveBack(message);
      setError(text);
      finish();
    };
    const onEvent = (event: string, payload: Record<string, unknown>) => {
      if (mine !== run.current) return;
      // Logged out meanwhile: the request ends, and nothing of it is stored.
      if (api.isStoringStopped()) {
        run.current += 1;
        stopper.current?.();
        return;
      }
      if (blockedRef.current) return fail(changedMeanwhile);
      if (event === 'error') {
        fail(typeof payload.message === 'string' && payload.message ? payload.message : 'No change could be made. Nothing was changed.');
        return;
      }
      if (event !== 'change') return;
      if (!isObject(payload.sections)) return fail(UNREADABLE);
      const note = typeof payload.note === 'string' ? payload.note.trim() : '';
      const check = Array.isArray(payload.check) ? payload.check.filter((t): t is string => typeof t === 'string' && t.trim() !== '') : [];
      const texts = (v: unknown) => (Array.isArray(v) ? v.filter((t): t is string => typeof t === 'string' && t.trim() !== '').map((t) => t.trim()) : []);
      const unmarked = texts(payload.unmarked);
      const notShown = texts(payload.not_shown);
      const renamed = Array.isArray(payload.renamed)
        ? payload.renamed.flatMap((r): Renamed[] =>
            isObject(r) && typeof r.from === 'string' && typeof r.to === 'string' && r.from.trim() && r.to.trim() ? [{ from: r.from.trim(), to: r.to.trim() }] : []
          )
        : [];
      const applied = editor.applyChange(payload.sections, asked);
      if (!applied.ok) return fail(applied.why === 'changed' ? changedMeanwhile : UNREADABLE);
      const { paths, removed } = applied.changed ? changesBetween(shape, applied.before, applied.after) : { paths: [], removed: [] };
      const turn: Turn = {
        id: newTurnId(), you: message, answer: note, check, removed, renamed, unmarked, notShown, changed: applied.changed, undone: false, replaced: false, saved: false,
      };
      if (applied.changed) chats.froms.set(turn.id, { from: applied.before, after: applied.after });
      const was = isObject(applied.before) ? applied.before : {};
      const sectionsBefore = Object.fromEntries(Object.keys(payload.sections).map((n) => [n, was[n] ?? null]));
      chats.update(key, (c) => addTurn(c, turn, applied.changed ? sectionsBefore : null, editor.revision));
      if (applied.changed) setTint({ after: applied.after, paths, id: turn.id });
      finish();
    };
    try {
      stopper.current = callRef.current(id, body, onEvent, fail);
    } catch {
      // The page is leaving (another person signed in or out); nothing was sent.
      fail(LOST);
    }
  }, [canSend, box, editor, chats, key, provider, id, giveBack, finish, changedMeanwhile]);

  const turns: TurnView[] = chat.turns.map((t) => ({ ...t, canUndo: !editor.asking && !editor.saving && canUndoTurn(t, draft, chats.froms),
    canShow: tinted?.id === t.id && tinted.paths.length > 0,
  }));

  return {
    turns, pending, running, error, box, setBox, send, stop, whyNot, canSend, tinted: tinted && { paths: tinted.paths }, reveal,
    undo: editor.undoChange,
    show: () => reveal.current?.(false),
  };
}
