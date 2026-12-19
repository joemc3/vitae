import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import * as api from '@/services/api';
import { useDrafts } from '@/contexts/drafts-context';
import { useDraftView } from '@/hooks/use-draft-view';
import {
  endStep, hasUnsaved, isDirty, labelOf, pathOfLoc, redo, sameContent, sameStructure, setText, startDraft, undo,
  type Base, type DraftState,
} from '@/components/page-editor/draft';
import { RESUME_SHAPE } from '@/components/page-editor/resume-shape';
import { draftKey } from '@/lib/draft-storage';
import type { ResumeContent, ResumeContentResponse } from '@/types/resume';

export const UNKNOWN =
  'The server did not answer, or failed: it is not known whether this was saved. Saving again is safe.';
const NOT_LOOKED_AT = 'What is stored could not be looked at. Your changes are still here, not saved. Try Save again.';

type Sent =
  | { kind: 'ok'; data: ResumeContentResponse }
  | { kind: 'invalid'; detail: unknown }
  | { kind: 'conflict'; detail: string }
  | { kind: 'unknown' }
  | { kind: 'other'; message: string };

export interface Problem {
  path: string;
  text: string;
}

const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

function reply(err: unknown) {
  const response = (err as { response?: { status?: number; data?: { detail?: unknown } } })?.response;
  return { response, status: response?.status, detail: response?.data?.detail };
}

const baseOf = (d: ResumeContentResponse): Base => ({ content: d.content, revision: d.revision });

/**
 * The draft of one resume and everything done with it: typing, undo, saving (also when an answer
 * is lost, or somebody else saved), and asking for a new view of the page.
 */
export function useResumeEditor(id: string, server: ResumeContentResponse | undefined) {
  const key = draftKey('resume', id);
  const contentKey = ['resume-content', id];
  const drafts = useDrafts();
  const queryClient = useQueryClient();
  const draft = drafts.drafts[key];
  const shape = RESUME_SHAPE;

  const serverRef = useRef(server);
  serverRef.current = server;
  const savingRef = useRef(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');
  const [problems, setProblems] = useState<Problem[]>([]);
  const [focusPath, setFocusPath] = useState<{ path: string; n: number } | null>(null);
  const [saved, setSaved] = useState(false);

  const current = useCallback(() => drafts.get(key)?.now ?? serverRef.current?.content, [drafts, key]);
  // The page shown is not the draft's (the indexes of its texts would not fit): nothing is typed into it.
  const viewRef = useRef<{ content: unknown } | null>(null);
  const lockedNow = () => {
    const v = viewRef.current;
    const s = drafts.get(key);
    if (!v) return false;
    return s ? !sameStructure(shape, v.content, s.now) : !!serverRef.current && !same(v.content, serverRef.current.content);
  };
  const { view, error: viewError, ask, lastAsked, cursor, enter, leave } = useDraftView(
    (c) => api.viewResume(id, c as ResumeContent),
    current,
    draft?.now ?? server?.content,
    lockedNow
  );
  viewRef.current = view;
  // What a save stored, when its structure is not the draft's and the cursor was in a text: taken when it leaves.
  const takeLater = useRef<ResumeContentResponse | null>(null);

  // On opening.
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current || !server) return;
    opened.current = true;
    ask();
  }, [server, ask]);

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
      if (sameContent(shape, s.now, stored.content)) drafts.edit(key, null, (st) => rebase(st));
      else {
        const fresh = drafts.edit(key, null, () => startDraft(shape, stored));
        if (fresh) ask(fresh.now);
      }
    } else if (sameContent(shape, s.now, stored.content) || (s.unanswered !== null && sameContent(shape, s.unanswered, stored.content))) {
      // It was our own save.
      drafts.edit(key, null, (st) => rebase(st));
    } else if (!s.conflict) {
      drafts.edit(key, null, (st) => ({ ...st, conflict: true }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [server]);

  const edit = useCallback(
    (fn: (s: DraftState) => DraftState) => {
      const base = serverRef.current ? baseOf(serverRef.current) : null;
      return drafts.edit(key, base, fn);
    },
    [drafts, key]
  );

  const onText = useCallback(
    (paths: string[], text: string) => {
      edit((s) => setText(s, paths, text, { time: Date.now() }));
    },
    [edit]
  );

  const onLeave = useCallback(
    (path: string, changed: boolean) => {
      drafts.edit(key, null, endStep);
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
          const next = drafts.edit(key, null, (st) => ({ ...st, now: later.content }));
          ask(next?.now);
        }, 0);
      }
      if (asked) return;
      if (changed && shape.redraw(path.split('.'))) ask();
    },
    [drafts, key, shape, ask, leave, cursor]
  );

  const stepBy = useCallback(
    (fn: (s: DraftState) => DraftState) => {
      const s = drafts.edit(key, null, fn);
      if (s) ask(s.now);
    },
    [drafts, key, ask]
  );
  const onUndo = useCallback(() => stepBy(undo), [stepBy]);
  const onRedo = useCallback(() => stepBy(redo), [stepBy]);

  const clearSaying = () => {
    setNotice('');
    setProblems([]);
  };

  const discard = useCallback(() => {
    const had = drafts.get(key)?.unanswered != null;
    drafts.forget(key);
    clearSaying();
    // A save nobody answered may have been written: look at what is stored.
    if (had) void queryClient.invalidateQueries({ queryKey: contentKey });
    if (serverRef.current) ask(serverRef.current.content);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drafts, key, ask, queryClient]);

  // What is stored now; null (with a sentence said) when it cannot be looked at.
  const fetchStored = useCallback(async (): Promise<ResumeContentResponse | null> => {
    try {
      const data = await api.getResumeContent(id);
      return data;
    } catch (err) {
      const { status, detail } = reply(err);
      setNotice(status === 409 && typeof detail === 'string' ? detail : NOT_LOOKED_AT);
      return null;
    }
  }, [id]);

  const send = useCallback(
    async (revision: number, content: unknown): Promise<Sent> => {
      try {
        const data = await api.saveResumeContent(id, { revision, content: content as ResumeContent, reason: 'edit' });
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
    [id]
  );

  const putStored = useCallback(
    async (data: ResumeContentResponse) => {
      await queryClient.cancelQueries({ queryKey: contentKey });
      queryClient.setQueryData(contentKey, data);
      void queryClient.invalidateQueries({ queryKey: ['resumes'] });
    },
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
  const save = useCallback(
    async (instead = false) => {
      if (savingRef.current || !drafts.get(key)) return;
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
          const result = await send(s.base.revision, sent);

          if (result.kind === 'ok') {
            const data = result.data;
            const typedSince = drafts.get(key)?.now !== sent;
            // The cursor is in a text and the stored content has another structure (blank lines went):
            // the page stays as it is under the cursor, and the stored content is taken when it leaves.
            const holdBack = !typedSince && !!cursor.current && !sameStructure(shape, data.content, sent);
            takeLater.current = holdBack ? data : null;
            drafts.edit(key, null, (st) => ({
              ...st, base: baseOf(data), now: st.now === sent && !holdBack ? data.content : st.now, unanswered: null, conflict: false,
            }));
            await putStored(data);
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
            setNotice(UNKNOWN);
            return;
          }
          if (result.kind === 'invalid') {
            drafts.edit(key, null, (st) => ({ ...st, unanswered: null }));
            if (resend) continue;
            showProblems(result.detail);
            return;
          }
          if (result.kind === 'other') {
            drafts.edit(key, null, (st) => ({ ...st, unanswered: null }));
            setNotice(result.message);
            return;
          }
          // 409: somebody else saved, or the PDF is being made.
          if (/being made/i.test(result.detail)) {
            drafts.edit(key, null, (st) => ({ ...st, unanswered: null }));
            setNotice(result.detail);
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
            drafts.edit(key, null, (st) => ({
              ...st, base: baseOf(fresh), now: st.now === sent ? fresh.content : st.now, unanswered: null, conflict: false,
            }));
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
    [drafts, key, queryClient, fetchStored, putStored, send, showProblems, ask, shape]
  );

  // The stored one replaces the draft (the person was asked first).
  const loadStored = useCallback(async () => {
    const fresh = await fetchStored();
    if (!fresh) return;
    await putStored(fresh);
    drafts.forget(key);
    clearSaying();
    ask(fresh.content);
  }, [drafts, key, fetchStored, putStored, ask]);

  const renderAgain = useCallback(async () => {
    try {
      const data = await api.renderResume(id);
      await queryClient.cancelQueries({ queryKey: contentKey });
      queryClient.setQueryData(contentKey, data);
      setNotice('');
    } catch (err) {
      const { status, detail } = reply(err);
      setNotice(typeof detail === 'string' && detail && status !== undefined && status < 500 ? detail : 'The PDF could not be started. Try again.');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, queryClient]);

  return {
    draft,
    content: draft?.now ?? server?.content,
    // Nothing is typed into a page that is not the draft's: its indexes would not fit.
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
    onEnter: enter,
    onText, onLeave, onUndo, onRedo,
    discard, save, loadStored, renderAgain,
  };
}
