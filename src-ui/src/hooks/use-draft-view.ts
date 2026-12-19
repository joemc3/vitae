import { useCallback, useEffect, useRef, useState } from 'react';

export interface DraftView {
  html: string;
  /** The content this html was drawn for. */
  content: unknown;
}

const AGAIN_MS = 400;

const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

/**
 * The page's own view of a draft. Typing asks for nothing: the caller asks when a text that
 * changes the picture was left, after undo and redo, a discard, a save, and on opening. An answer
 * is shown only when the draft is still the one it was asked for; otherwise it asks again 400 ms
 * after the last change. The page that is shown stays while a new one is on its way, and when
 * asking fails.
 */
export function useDraftView(
  fetchView: (content: unknown) => Promise<{ html: string }>,
  /** The draft as it is this moment. */
  current: () => unknown,
  /** Changes whenever the draft does. */
  version: unknown
) {
  const [view, setView] = useState<DraftView | null>(null);
  const [error, setError] = useState<unknown>(null);
  const seq = useRef(0);
  const again = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const alive = useRef(true);
  /** The content the last question was about. */
  const lastAsked = useRef<unknown>(undefined);
  const fetchRef = useRef(fetchView);
  fetchRef.current = fetchView;
  const currentRef = useRef(current);
  currentRef.current = current;

  const ask = useCallback((content?: unknown) => {
    const asked = content !== undefined ? content : currentRef.current();
    if (asked === undefined) return;
    clearTimeout(timer.current);
    again.current = false;
    lastAsked.current = asked;
    const n = ++seq.current;
    fetchRef.current(asked).then(
      (res) => {
        if (!alive.current || n !== seq.current) return;
        if (same(asked, currentRef.current())) {
          setView({ html: res.html, content: asked });
          setError(null);
        } else {
          again.current = true;
          timer.current = setTimeout(() => ask(), AGAIN_MS);
        }
      },
      (err: unknown) => {
        if (!alive.current || n !== seq.current) return;
        setError(err ?? new Error('failed'));
      }
    );
  }, []);

  // Every change moves the time of the next try.
  useEffect(() => {
    if (!again.current) return;
    clearTimeout(timer.current);
    timer.current = setTimeout(() => ask(), AGAIN_MS);
  }, [version, ask]);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      clearTimeout(timer.current);
    };
  }, []);

  return { view, error, ask, lastAsked };
}
