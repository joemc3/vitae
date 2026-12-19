import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { hasUnsaved, startDraft, type Base, type DraftState } from '@/components/page-editor/draft';
import { RESUME_SHAPE } from '@/components/page-editor/resume-shape';
import { SITE_SHAPE_ALL } from '@/components/page-editor/site-shape';
import { loadDrafts, storeDrafts, type DraftKind, type Drafts } from '@/lib/draft-storage';
import { isLeaving, isStoringStopped } from '@/services/api';

// A site's draft is made with every field a place; the page that shows it gives it its own shape (the hook).
const SHAPES = { resume: RESUME_SHAPE, site: SITE_SHAPE_ALL };

interface DraftsValue {
  /** The drafts as of the last render. */
  drafts: Drafts;
  /** The draft as it is this moment (also between two renders). */
  get: (key: string) => DraftState | undefined;
  /**
   * Changes a draft, making it from `base` first when there is none. Returns the new state.
   * The draft is also in the tab's storage at once when it has something to lose.
   */
  edit: (key: string, base: Base | null, fn: (s: DraftState) => DraftState) => DraftState | undefined;
  /** Forgets a draft (and what the tab's storage holds of it). */
  forget: (key: string) => void;
  /** Typed text, or a save nobody has answered, that would be lost: in any draft. */
  hasUnsaved: boolean;
  isUnsaved: (key: string) => boolean;
}

const DraftsContext = createContext<DraftsValue | null>(null);

// Above the pages, like the Profile forms: a draft survives leaving its page even where the
// storage is forbidden, and the question at Log out and the browser's warning see every draft.
export function DraftsProvider({ personId, children }: { personId: string; children: React.ReactNode }) {
  const [drafts, setDrafts] = useState<Drafts>(() => loadDrafts(personId, SHAPES));
  const ref = useRef(drafts);

  const commit = useCallback(
    (next: Drafts) => {
      ref.current = next;
      setDrafts(next);
      // At each change, not after the next render: a tab closed now still has it.
      // Not once the page is leaving (Log out): an answer that comes late must not write it back.
      if (!isStoringStopped()) storeDrafts(personId, next);
    },
    [personId]
  );

  const get = useCallback((key: string) => ref.current[key], []);

  const edit = useCallback(
    (key: string, base: Base | null, fn: (s: DraftState) => DraftState) => {
      const existing = ref.current[key];
      let s = existing;
      if (!s) {
        const kind = key.split(':')[0] as DraftKind;
        const shape = SHAPES[kind as keyof typeof SHAPES];
        if (!base || !shape) return undefined;
        s = startDraft(shape, base);
      }
      const next = fn(s);
      // A draft that was only just made and not changed is not kept.
      if (next !== existing && (existing || next !== s)) commit({ ...ref.current, [key]: next });
      return next;
    },
    [commit]
  );

  const forget = useCallback(
    (key: string) => {
      if (!(key in ref.current)) return;
      const next = { ...ref.current };
      delete next[key];
      commit(next);
    },
    [commit]
  );

  const unsaved = useMemo(() => Object.values(drafts).some(hasUnsaved), [drafts]);
  const isUnsaved = useCallback((key: string) => !!drafts[key] && hasUnsaved(drafts[key]), [drafts]);

  // The browser's own warning, but not when the app itself leaves (signing in or out, the
  // reload because someone else signed in, a refused sign-in).
  useEffect(() => {
    if (!unsaved) return;
    const warn = (e: BeforeUnloadEvent) => {
      if (isLeaving()) return;
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [unsaved]);

  const value = useMemo(
    () => ({ drafts, get, edit, forget, hasUnsaved: unsaved, isUnsaved }),
    [drafts, get, edit, forget, unsaved, isUnsaved]
  );
  return <DraftsContext.Provider value={value}>{children}</DraftsContext.Provider>;
}

export function useDrafts() {
  const context = useContext(DraftsContext);
  if (!context) throw new Error('useDrafts must be used within a DraftsProvider');
  return context;
}
