import { useCallback, useEffect, useRef, useState } from 'react';

// The server puts this meta first in every document's head. It is what keeps a script in a
// draft from running, so a document without it is not shown.
const CSP_FIRST = /^\s*<!doctype html[^>]*>\s*<html[^>]*>\s*<head[^>]*>\s*<meta\s+http-equiv=["']Content-Security-Policy["']/i;
const CSP_FIRST_NO_DOCTYPE = /^\s*<html[^>]*>\s*<head[^>]*>\s*<meta\s+http-equiv=["']Content-Security-Policy["']/i;

function hasPolicyFirst(html: string): boolean {
  return CSP_FIRST.test(html) || CSP_FIRST_NO_DOCTYPE.test(html);
}

/**
 * A document from the server, shown as it looks. `allow-scripts` is there although nothing in
 * the document may run: without it WebKit delivers no events to listeners attached from the
 * parent page (bugs.webkit.org 218086), which the editing of the next stage needs. The
 * document's own Content-Security-Policy is what keeps scripts from running.
 */
export function PageFrame({ html, title }: { html: string; title: string }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const cleanup = useRef<(() => void) | null>(null);
  const [height, setHeight] = useState(0);
  const allowed = hasPolicyFirst(html);

  const attach = useCallback(() => {
    cleanup.current?.();
    cleanup.current = null;
    const doc = ref.current?.contentDocument;
    const root = doc?.documentElement;
    if (!doc || !root) return;

    // Its box, not scrollHeight: that is never less than the frame's own height, so a page that
    // gets shorter on a wider window would keep an empty foot.
    const measure = () => setHeight(Math.ceil(root.getBoundingClientRect().height));
    measure();

    // Links inside do nothing: a mailto: or resume.pdf would act inside the frame.
    const stop = (e: Event) => {
      if ((e.target as Element | null)?.closest?.('a')) e.preventDefault();
    };
    doc.addEventListener('click', stop);
    doc.addEventListener('auxclick', stop);

    // The height follows the document when its width or its fonts change it.
    let observer: ResizeObserver | undefined;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(measure);
      observer.observe(root);
    }
    void doc.fonts?.ready.then(measure);

    cleanup.current = () => {
      doc.removeEventListener('click', stop);
      doc.removeEventListener('auxclick', stop);
      observer?.disconnect();
    };
  }, []);

  useEffect(() => () => cleanup.current?.(), []);

  if (!allowed) {
    return (
      <p role="alert" className="text-sm text-muted-foreground">
        This page cannot be shown.
      </p>
    );
  }

  return (
    <iframe
      ref={ref}
      title={title}
      sandbox="allow-same-origin allow-scripts"
      srcDoc={html}
      onLoad={attach}
      scrolling="no"
      className="block w-full border-0 bg-white"
      style={{ height: height || undefined, minHeight: height ? undefined : 400 }}
    />
  );
}
