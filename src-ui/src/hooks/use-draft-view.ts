import { useCallback, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { getText } from '@/components/page-editor/draft';

export interface DraftView {
  html: string;
  /** The content this html was drawn for. */
  content: unknown;
}

const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);
const has = (html: string, path: string) => html.includes(`data-edit="${path}"`);

/**
 * The page's own view of a draft. Typing asks for nothing: the caller asks when a text that
 * changes the picture was left, after undo and redo, a discard, a save, and on opening.
 *
 * An answer is HELD (not shown, and owed) when the draft is no longer the one it was asked for,
 * when the cursor is in a text that differs from what it was when the cursor came in, or when the
 * new page has no place for the cursor's text. A view that is owed is asked for when the cursor
 * leaves, or at once when there is no cursor. The page that is shown stays meanwhile, and when
 * asking fails. While the page is `locked` nothing can be typed, so the answer for the present
 * draft is always shown.
 */
export function useDraftView(
  fetchView: (content: unknown) => Promise<{ html: string }>,
  /** The draft as it is this moment. */
  current: () => unknown,
  /** Changes whenever the draft does. */
  version: unknown,
  /** Whether the page shown is not the draft's (nothing can be typed into it). */
  isLocked: () => boolean,
  /**
   * While `active`, typing goes to the draft and not to the page. A view is taken then when its
   * structure is the draft's (`fits`), even if texts differ by now: it is owed, and asked for
   * again at the next leave. Any other is asked for again at once. `taken` follows the view.
   */
  hold?: { active: () => boolean; fits: (asked: unknown, now: unknown) => boolean; taken: (html: string) => void }
) {
  const [view, setView] = useState<DraftView | null>(null);
  const [error, setError] = useState<unknown>(null);
  const seq = useRef(0);
  const owed = useRef(false);
  const alive = useRef(true);
  /** The content the last question was about. */
  const lastAsked = useRef<unknown>(undefined);
  /** Where the cursor is: the text, and what it said when the cursor came in. */
  const cursor = useRef<{ path: string; original: string } | null>(null);
  const fetchRef = useRef(fetchView);
  fetchRef.current = fetchView;
  const currentRef = useRef(current);
  currentRef.current = current;
  const lockedRef = useRef(isLocked);
  lockedRef.current = isLocked;
  const holdRef = useRef(hold);
  holdRef.current = hold;

  const ask = useCallback((content?: unknown) => {
    const asked = content !== undefined ? content : currentRef.current();
    if (asked === undefined) return;
    owed.current = false;
    lastAsked.current = asked;
    const n = ++seq.current;
    fetchRef.current(asked).then(
      (res) => {
        if (!alive.current || n !== seq.current) return;
        const now = currentRef.current();
        const isDraft = same(asked, now);
        const h = holdRef.current;
        if (h?.active()) {
          if (isDraft || h.fits(asked, now)) {
            owed.current = !isDraft;
            // In the page before the next key can arrive.
            flushSync(() => {
              setView({ html: res.html, content: asked });
              setError(null);
              h.taken(res.html);
            });
          } else ask();
          return;
        }
        const c = cursor.current;
        const blocked =
          !!c && !lockedRef.current() && ((getText(now, c.path) ?? '') !== c.original || !has(res.html, c.path));
        if (isDraft && !blocked) {
          // A cursor in a text this page does not have is no cursor any more.
          if (c && !has(res.html, c.path)) cursor.current = null;
          setView({ html: res.html, content: asked });
          setError(null);
        } else if (!isDraft && !cursor.current) {
          ask();
        } else {
          owed.current = true;
        }
      },
      (err: unknown) => {
        if (!alive.current || n !== seq.current) return;
        setError(err ?? new Error('failed'));
      }
    );
  }, []);

  /** The cursor came into a text. */
  const enter = useCallback((path: string) => {
    cursor.current = { path, original: getText(currentRef.current(), path) ?? '' };
  }, []);

  /** The cursor left. Returns whether a view that was owed has been asked for now. */
  const leave = useCallback(() => {
    cursor.current = null;
    if (!owed.current) return false;
    ask();
    return true;
  }, [ask]);

  // Without a cursor, an owed view is asked for at once.
  useEffect(() => {
    if (owed.current && !cursor.current) ask();
  }, [version, ask]);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  /** The page shown lacks something the draft has: it is asked for again at the next leave. */
  const owe = useCallback(() => {
    owed.current = true;
  }, []);

  return { view, error, ask, lastAsked, cursor, enter, leave, owe };
}
