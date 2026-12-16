import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { SECTION } from '@/components/profile/section-defs';
import {
  afterConflict,
  afterOwnSave,
  buildRequest,
  isDirty,
  listOf,
  newForm,
  problemsOf,
  type Entry,
  type FormState,
  type SectionKey,
} from '@/components/profile/form-model';
import { useSaveSection, type SaveResult } from '@/hooks/use-profile-sections';
import { isLeaving } from '@/services/api';
import { profileChanged } from '@/lib/profile-changed';
import { loadForms, storeForms, type Forms } from '@/lib/profile-forms-storage';
import type { ProfileResponse } from '@/types/api';

const UNKNOWN =
  'The server did not answer, or failed: it is not known whether this was saved. Saving again is safe.';
const LOADED = 'The profile was loaded again, so what you see is what is stored.';
const NOT_LOADED = 'Reload this page to see what is stored now.';
const CANCEL_UNKNOWN =
  'It is not known whether your last save was written. Reload this page when the server answers.';
const CANCEL_CONFLICT =
  'This section was changed somewhere else, and the page may not show it. Reload this page when the server answers.';

interface FormsValue {
  forms: Forms;
  /** A save of that section is on its way. */
  saving: Partial<Record<SectionKey, boolean>>;
  /** What the last move, removal or grouping of that section said when it failed. */
  actionError: Partial<Record<SectionKey, string>>;
  hasOpen: boolean;
  /** Typed text, or a save nobody has answered, that would be lost. */
  hasUnsaved: boolean;
  openEdit: (section: SectionKey, index: number | null) => void;
  openAdd: (section: SectionKey, seed?: Entry, place?: 'first' | 'last' | number) => void;
  change: (section: SectionKey, field: string, value: string | boolean) => void;
  cancel: (section: SectionKey) => Promise<void>;
  submit: (section: SectionKey) => Promise<void>;
  /** Saves the whole section: `base` is the list the buttons were drawn from, `value` what it becomes. */
  act: (section: SectionKey, base: Entry[], value: Entry[]) => Promise<void>;
}

const FormsContext = createContext<FormsValue | null>(null);

function stored(profile: ProfileResponse | undefined, section: SectionKey): unknown {
  return (profile?.data as Record<string, unknown> | undefined)?.[section];
}

// Above the pages, like the synthesis: typed text survives leaving the Profile page, and the
// tab's storage (under the person's id) carries it over a reload or a sign-in that ran out.
export function ProfileFormsProvider({ personId, children }: { personId: string; children: React.ReactNode }) {
  const queryClient = useQueryClient();
  const { save, reload } = useSaveSection();
  const [forms, setForms] = useState<Forms>(() => loadForms(personId));
  const formsRef = useRef(forms);
  const [saving, setSaving] = useState<Partial<Record<SectionKey, boolean>>>({});
  const savingRef = useRef(saving);
  const [actionError, setActionError] = useState<Partial<Record<SectionKey, string>>>({});

  const commit = useCallback((section: SectionKey, f: FormState | undefined) => {
    const next = { ...formsRef.current };
    if (f) next[section] = f;
    else delete next[section];
    formsRef.current = next;
    setForms(next);
  }, []);
  const patch = useCallback(
    (section: SectionKey, p: Partial<FormState>) => {
      const f = formsRef.current[section];
      if (f) commit(section, { ...f, ...p });
    },
    [commit]
  );
  const setBusy = useCallback((section: SectionKey, on: boolean) => {
    savingRef.current = { ...savingRef.current, [section]: on };
    setSaving(savingRef.current);
  }, []);

  useEffect(() => storeForms(personId, forms), [personId, forms]);

  const hasOpen = Object.keys(forms).length > 0;
  const hasUnsaved = (Object.entries(forms) as [SectionKey, FormState][]).some(([k, f]) => isDirty(SECTION[k], f));

  // The browser's own warning, but not when the app itself leaves (signing in or out, the
  // reload because someone else signed in, a refused sign-in).
  useEffect(() => {
    if (!hasUnsaved) return;
    const warn = (e: BeforeUnloadEvent) => {
      if (isLeaving()) return;
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [hasUnsaved]);

  const profile = () => queryClient.getQueryData<ProfileResponse>(['profile']);

  const openEdit = useCallback(
    (section: SectionKey, index: number | null) => {
      if (formsRef.current[section]) return;
      const def = SECTION[section];
      const base = stored(profile(), section) ?? (def.kind === 'object' ? {} : []);
      const seed = def.kind === 'object' ? (base as Entry) : listOf(base)[index ?? 0];
      if (!seed) return;
      commit(section, newForm(def, base, { mode: 'edit', index, seed, target: seed }));
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [commit]
  );

  const openAdd = useCallback(
    (section: SectionKey, seed: Entry = {}, place?: 'first' | 'last' | number) => {
      if (formsRef.current[section]) return;
      const def = SECTION[section];
      commit(section, newForm(def, listOf(stored(profile(), section)), { seed, ...(place !== undefined && { place }) }));
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [commit]
  );

  const change = useCallback(
    (section: SectionKey, field: string, value: string | boolean) => {
      const f = formsRef.current[section];
      if (!f) return;
      const draft = { ...f.draft, [field]: value };
      let endWas = f.endWas;
      // A job one still has has no end; unticking brings back what ticking took away.
      if (field === 'current' && 'end_date' in draft) {
        if (value === true) {
          if (draft.end_date !== '') endWas = String(draft.end_date);
          draft.end_date = '';
        } else if (draft.end_date === '') {
          draft.end_date = endWas;
          endWas = '';
        }
      }
      commit(section, { ...f, draft, endWas });
    },
    [commit]
  );

  // A form that may have written something, or whose page may be out of date, ends with a
  // look at what is stored; any other cancel sends nothing.
  const cancel = useCallback(
    async (section: SectionKey) => {
      const f = formsRef.current[section];
      commit(section, undefined);
      if (!f || (!f.unanswered && !f.notLoaded) || savingRef.current[section]) return;
      setBusy(section, true);
      setActionError((e) => ({ ...e, [section]: '' }));
      try {
        const now = await reload();
        if (now) profileChanged(queryClient);
        else setActionError((e) => ({ ...e, [section]: f.unanswered ? CANCEL_UNKNOWN : CANCEL_CONFLICT }));
      } finally {
        setBusy(section, false);
      }
    },
    [commit, reload, setBusy, queryClient]
  );

  const submit = useCallback(
    async (section: SectionKey) => {
      let f = formsRef.current[section];
      if (!f || savingRef.current[section]) return;
      const def = SECTION[section];
      setBusy(section, true);
      try {
        patch(section, { problems: [], notice: '' });
        let result: SaveResult;
        // The earlier save was never answered: it goes again exactly as it was. If it was
        // written, the typed text goes on top of it; otherwise this save would meet its own
        // first one as somebody else's change.
        if (f.unanswered) {
          result = await save(section as never, f.unanswered.base, f.unanswered.value);
          if (result.kind === 'ok') {
            f = afterOwnSave(def, f, stored(result.profile, section));
            commit(section, f);
          } else if (result.kind === 'unknown') {
            patch(section, { notice: UNKNOWN });
            return;
          } else if (result.kind === 'other') {
            // Only a conflict or a refusal of the typed text says anything about the earlier save.
            patch(section, { notice: result.message });
            return;
          } else {
            f = { ...f, unanswered: null };
            commit(section, f);
          }
        }
        const request = buildRequest(def, f);
        commit(section, { ...f, unanswered: request });
        result = await save(section as never, request.base, request.value);
        if (result.kind === 'ok') {
          commit(section, undefined);
        } else if (result.kind === 'unknown') {
          patch(section, { notice: UNKNOWN });
        } else if (result.kind === 'invalid') {
          const problems = problemsOf(def, result.detail, request.entryIndex);
          patch(section, { unanswered: null, problems, problemsVersion: f.problemsVersion + 1, notice: '' });
        } else if (result.kind === 'conflict') {
          const now = await reload();
          const current = formsRef.current[section];
          if (!current) return;
          if (now) commit(section, afterConflict(def, { ...current, unanswered: null }, stored(now, section), result.detail));
          else patch(section, { unanswered: null, notLoaded: true, notice: `${result.detail} ${NOT_LOADED}` });
        } else {
          patch(section, { unanswered: null, notice: result.message });
        }
      } finally {
        setBusy(section, false);
      }
    },
    [save, reload, commit, patch, setBusy]
  );

  const act = useCallback(
    async (section: SectionKey, base: Entry[], value: Entry[]) => {
      if (savingRef.current[section] || formsRef.current[section]) return;
      setBusy(section, true);
      setActionError((e) => ({ ...e, [section]: '' }));
      try {
        const result = await save(section as never, base, value);
        if (result.kind === 'ok') return;
        const now = result.kind === 'unknown' || result.kind === 'conflict' ? await reload() : null;
        const said = (text: string) => setActionError((e) => ({ ...e, [section]: text }));
        if (result.kind === 'unknown') {
          said(
            now
              ? `The change was not confirmed: the server did not answer. ${LOADED} Trying again is safe.`
              : 'It is not known whether the change was saved. Reload this page when the server answers. Trying again is safe.'
          );
        } else if (result.kind === 'conflict') {
          said(`${result.detail} ${now ? LOADED : NOT_LOADED}`);
        } else if (result.kind === 'invalid') {
          const problems = problemsOf(SECTION[section], result.detail, null);
          said(`The change was refused: ${problems.map((p) => p.msg).join(' ') || 'it could not be saved.'}`);
        } else {
          said(result.message);
        }
      } finally {
        setBusy(section, false);
      }
    },
     
    [save, reload, setBusy]
  );

  const value = useMemo(
    () => ({ forms, saving, actionError, hasOpen, hasUnsaved, openEdit, openAdd, change, cancel, submit, act }),
    [forms, saving, actionError, hasOpen, hasUnsaved, openEdit, openAdd, change, cancel, submit, act]
  );
  return <FormsContext.Provider value={value}>{children}</FormsContext.Provider>;
}

export function useProfileForms() {
  const context = useContext(FormsContext);
  if (!context) throw new Error('useProfileForms must be used within a ProfileFormsProvider');
  return context;
}
