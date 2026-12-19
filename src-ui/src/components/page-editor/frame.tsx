import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { getText, labelOf, type Shape } from './draft';

// The server puts this meta first in every document's head. It is what keeps a script in a
// draft from running, so a document without it is not shown.
const CSP_FIRST = /^\s*<!doctype html[^>]*>\s*<html[^>]*>\s*<head[^>]*>\s*<meta\s+http-equiv=["']Content-Security-Policy["']/i;
const CSP_FIRST_NO_DOCTYPE = /^\s*<html[^>]*>\s*<head[^>]*>\s*<meta\s+http-equiv=["']Content-Security-Policy["']/i;

function hasPolicyFirst(html: string): boolean {
  return CSP_FIRST.test(html) || CSP_FIRST_NO_DOCTYPE.test(html);
}

export interface FrameDraft {
  content: unknown;
  shape: Shape;
}

export interface PageFrameProps {
  html: string;
  title: string;
  /** The draft shown. Without it, and without `onText`, the frame only shows. */
  draft?: FrameDraft;
  /** The content `html` was drawn for: a text typed since is put into the new page. */
  drawnFor?: unknown;
  /** Nothing can be edited: somebody else is writing. */
  locked?: boolean;
  /** Typing (also an undone text, an Escape): one text for one or more paths. */
  onText?: (paths: string[], text: string) => void;
  /** The cursor came into a text. */
  onEnter?: (path: string) => void;
  /** The cursor left a text; `changed` says whether it differs from when the cursor came in. */
  onLeave?: (path: string, changed: boolean) => void;
  onUndo?: () => void;
  onRedo?: () => void;
  /** Puts the cursor in a text (a new `n` does it again). */
  focusPath?: { path: string; n: number } | null;
}

const STYLE_ID = 'vitae-editor-style';
// Nothing here may move the layout: outlines take no room, and an empty text only shows its name.
const EDITOR_CSS = `
[data-edit] { cursor: text; outline: 1px solid transparent; outline-offset: 1px; white-space: pre-wrap; }
[data-edit]:hover { outline-color: rgba(37, 99, 235, 0.45); }
[data-edit]:focus { outline-color: #2563eb; caret-color: currentColor; }
[data-edit][data-empty] { display: inline-block; min-width: 1ch; min-height: 1em; vertical-align: baseline; }
[data-edit][data-empty]::before { content: attr(data-hint); color: #9ca3af; font-style: italic; }
@media (prefers-reduced-motion: no-preference) { [data-edit] { transition: outline-color 0.12s ease; } }
`;

// Line breaks and no-break spaces are ordinary spaces in a text.
const plain = (s: string | null) => (s ?? '').replace(/\r\n|[\r\n\u2028\u2029\u00a0]/g, ' ');

type Hit = { closest?: (s: string) => Element | null; parentElement?: Element | null; nodeType?: number };
function editOf(target: EventTarget | null): HTMLElement | null {
  const t = target as Hit | null;
  if (!t) return null;
  const el = t.nodeType === 3 ? t.parentElement : (t as Element);
  return (el?.closest?.('[data-edit]') as HTMLElement | null) ?? null;
}

const pathOf = (el: Element) => el.getAttribute('data-edit') ?? '';
const withOf = (el: Element) => (el.getAttribute('data-with') ?? '').split(/\s+/).filter(Boolean);
const setEmpty = (el: Element) => el.toggleAttribute('data-empty', plain(el.textContent) === '');

function plaintextSupported(doc: Document): boolean {
  const probe = doc.createElement('span');
  probe.setAttribute('contenteditable', 'plaintext-only');
  const v = (probe as HTMLElement).contentEditable as string | undefined;
  return v === undefined || v === 'plaintext-only';
}

interface Caret {
  start: number;
  end: number;
}

function caretOf(doc: Document, el: Element): Caret | null {
  try {
    const sel = doc.getSelection();
    if (!sel || sel.rangeCount === 0) return null;
    const r = sel.getRangeAt(0);
    if (!el.contains(r.startContainer) || !el.contains(r.endContainer)) return null;
    const pre = doc.createRange();
    pre.selectNodeContents(el);
    pre.setEnd(r.startContainer, r.startOffset);
    const start = pre.toString().length;
    pre.setEnd(r.endContainer, r.endOffset);
    return { start, end: pre.toString().length };
  } catch {
    return null;
  }
}

function setCaret(doc: Document, el: Element, caret: Caret | 'end') {
  try {
    const sel = doc.getSelection();
    if (!sel) return;
    const length = (el.textContent ?? '').length;
    const at = (n: number) => {
      const walker = doc.createTreeWalker(el, 4 /* NodeFilter.SHOW_TEXT */);
      let left = Math.min(n, length);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const size = (node.textContent ?? '').length;
        if (left <= size) return { node, offset: left };
        left -= size;
      }
      return { node: el, offset: 0 };
    };
    const range = doc.createRange();
    const from = at(caret === 'end' ? length : caret.start);
    const to = caret === 'end' ? from : at(caret.end);
    range.setStart(from.node, from.offset);
    range.setEnd(to.node, to.offset);
    sel.removeAllRanges();
    sel.addRange(range);
  } catch {
    // a selection that cannot be set is not worth a failure
  }
}

function findEdit(doc: Document, path: string): HTMLElement | null {
  for (const el of Array.from(doc.querySelectorAll<HTMLElement>('[data-edit]'))) if (pathOf(el) === path) return el;
  return null;
}

// Makes every text editable (or not), names it, and shows an empty one by its name.
function mark(doc: Document, editing: boolean, shape: Shape | undefined, plaintext: boolean) {
  const style = doc.getElementById(STYLE_ID);
  if (editing && !style) {
    const s = doc.createElement('style');
    s.id = STYLE_ID;
    s.setAttribute('data-editor', '');
    s.textContent = EDITOR_CSS;
    doc.head.appendChild(s);
  } else if (!editing && style) style.remove();

  const put = (el: Element, name: string, value: string) => {
    if (el.getAttribute(name) !== value) el.setAttribute(name, value);
  };
  for (const el of Array.from(doc.querySelectorAll('[data-edit]'))) {
    if (editing && shape) {
      const label = labelOf(shape, pathOf(el));
      put(el, 'contenteditable', plaintext ? 'plaintext-only' : 'true');
      put(el, 'role', 'textbox');
      put(el, 'aria-label', label);
      put(el, 'spellcheck', 'true');
      put(el, 'data-hint', label.includes(', ') ? label.slice(label.lastIndexOf(', ') + 2) : label);
      setEmpty(el);
    } else {
      for (const name of ['contenteditable', 'role', 'aria-label', 'spellcheck', 'data-hint', 'data-empty']) el.removeAttribute(name);
    }
  }
}

// The text of each marked element whose stored value is not the one `from` had gets it now.
function syncTexts(doc: Document, from: unknown, now: unknown) {
  for (const el of Array.from(doc.querySelectorAll('[data-edit]'))) {
    const path = pathOf(el);
    const was = getText(from, path);
    // A value that became missing is an empty text, when it had one.
    const text = getText(now, path) ?? (was ? '' : undefined);
    if (text === undefined || text === was) continue;
    if (plain(el.textContent) === text) continue;
    const caret = doc.activeElement === el ? caretOf(doc, el) : null;
    el.textContent = text;
    setEmpty(el);
    if (caret) setCaret(doc, el, caret);
  }
}

// Puts a new document into the one that is shown: the policy of the first stays, the listeners
// are on the document itself and stay, and a keystroke between two documents is never lost.
function replaceDocument(doc: Document, html: string) {
  const parsed = new DOMParser().parseFromString(html, 'text/html');
  parsed.querySelectorAll('script').forEach((s) => s.remove());

  const ours = (el: Element) => el.hasAttribute('data-editor');
  const mine = Array.from(doc.head.children).slice(1).filter((el) => !ours(el));
  const theirs = Array.from(parsed.head.children).slice(1);
  if (mine.map((el) => el.outerHTML).join('') !== theirs.map((el) => el.outerHTML).join('')) {
    mine.forEach((el) => el.remove());
    // Right after the policy, in their own order.
    let at: Node | null = doc.head.children[0] ?? null;
    for (const el of theirs) {
      const added = doc.importNode(el, true);
      if (at) at.parentNode?.insertBefore(added, at.nextSibling);
      else doc.head.appendChild(added);
      at = added;
    }
  }

  for (const a of Array.from(doc.body.attributes)) doc.body.removeAttribute(a.name);
  for (const a of Array.from(parsed.body.attributes)) doc.body.setAttribute(a.name, a.value);
  while (doc.body.firstChild) doc.body.removeChild(doc.body.firstChild);
  for (const node of Array.from(parsed.body.childNodes)) doc.body.appendChild(doc.importNode(node, true));
}

// Inserts text at the cursor so that an `input` follows, as typing would.
function insertText(doc: Document, el: HTMLElement, text: string) {
  let done = false;
  try {
    done = typeof doc.execCommand === 'function' && doc.execCommand('insertText', false, text);
  } catch {
    done = false;
  }
  if (done) return;
  const sel = doc.getSelection();
  if (!sel) return;
  let range = sel.rangeCount ? sel.getRangeAt(0) : null;
  if (!range || !el.contains(range.startContainer)) {
    range = doc.createRange();
    range.selectNodeContents(el);
    range.collapse(false);
  }
  range.deleteContents();
  const node = doc.createTextNode(text);
  range.insertNode(node);
  range.setStartAfter(node);
  range.collapse(true);
  sel.removeAllRanges();
  sel.addRange(range);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

/**
 * A document from the server, shown as it looks. `allow-scripts` is there although nothing in
 * the document may run: without it WebKit delivers no events to listeners attached from the
 * parent page (bugs.webkit.org 218086), which editing needs. The document's own
 * Content-Security-Policy is what keeps scripts from running.
 *
 * The document is loaded once. A later `html` is put into it in place, with the focus, the
 * cursor and the typed texts kept, so that no key is lost while a new view arrives.
 */
export function PageFrame(props: PageFrameProps) {
  const { html, title, draft, locked } = props;
  const ref = useRef<HTMLIFrameElement>(null);
  const cleanup = useRef<(() => void) | null>(null);
  const [height, setHeight] = useState(0);
  const [refused, setRefused] = useState(false);

  const latest = useRef(props);
  latest.current = props;

  const first = useRef<string | null>(null);
  if (first.current === null && hasPolicyFirst(html)) first.current = html;
  const shown = useRef<string | null>(null); // the html the document holds
  if (shown.current === null) shown.current = first.current;
  const pending = useRef<string | null>(null); // arrived during a composition or before the load
  const composing = useRef(false);
  const restoring = useRef(false);
  const focusRec = useRef<{ path: string; original: string; originals: Record<string, string>; shown?: string } | null>(null);
  const lastContent = useRef<unknown>(draft?.content);
  const doc = useRef<Document | null>(null);
  const measure = useRef<() => void>(() => {});
  const wasLoaded = useRef(false);

  const editing = () => !!latest.current.draft && !!latest.current.onText && !latest.current.locked;
  const plaintext = useRef(true);

  // A new document, or new texts: marks, then texts.
  const apply = useCallback((newHtml: string) => {
    const d = doc.current;
    if (!d || !d.body) return;
    const { draft: dr, drawnFor } = latest.current;
    // Only while the cursor really is in a text: the focus may have gone to a button around the page.
    const active = focusRec.current ? editOf(d.activeElement) : null;
    const activePath = active && pathOf(active) === focusRec.current?.path ? pathOf(active) : null;
    const caret = active ? caretOf(d, active) : null;

    restoring.current = true;
    try {
      replaceDocument(d, newHtml);
      mark(d, editing(), dr?.shape, plaintext.current);
      if (dr) syncTexts(d, drawnFor !== undefined ? drawnFor : lastContent.current, dr.content);
      if (activePath !== null) {
        const target = findEdit(d, activePath);
        const rec = focusRec.current;
        if (target) {
          target.focus({ preventScroll: true });
          if (caret) setCaret(d, target, caret);
          // The new page may show "Present" where the stored text is empty: not under the cursor.
          if (rec && dr && rec.path === activePath) {
            // The new page may name more places for this text (it became a heading over several
            // positions): Escape has to know what each of them said.
            for (const p of withOf(target)) if (!(p in rec.originals)) rec.originals[p] = getText(dr.content, p) ?? '';
            const stored = getText(dr.content, activePath) ?? '';
            const shownNow = plain(target.textContent);
            if (shownNow !== stored) {
              rec.shown = shownNow;
              target.textContent = stored;
              setEmpty(target);
              setCaret(d, target, 'end');
            }
          }
        } else if (rec && rec.path === activePath) {
          // The text the cursor was in is gone from the new page: it has no leave to tell.
          focusRec.current = null;
        }
      }
    } finally {
      restoring.current = false;
    }
    shown.current = newHtml;
    lastContent.current = dr?.content;
    measure.current();
  }, []);

  const attach = useCallback(() => {
    cleanup.current?.();
    cleanup.current = null;
    const d = ref.current?.contentDocument;
    const root = d?.documentElement;
    if (!d || !root) return;
    doc.current = d;
    wasLoaded.current = true;
    plaintext.current = plaintextSupported(d);

    // Its box, not scrollHeight: that is never less than the frame's own height, so a page that
    // gets shorter on a wider window would keep an empty foot.
    const measureNow = () => setHeight(Math.ceil(root.getBoundingClientRect().height));
    measure.current = measureNow;
    measureNow();

    const listeners: [string, (e: never) => void][] = [];
    const on = <E extends Event>(type: string, fn: (e: E) => void) => {
      d.addEventListener(type, fn as EventListener);
      listeners.push([type, fn as (e: never) => void]);
    };

    // Links inside do nothing: a mailto: or resume.pdf would act inside the frame.
    const stop = (e: Event) => {
      if ((e.target as Element | null)?.closest?.('a')) e.preventDefault();
    };
    on('click', stop);
    on('auxclick', stop);

    on<FocusEvent>('focusin', (e) => {
      const el = editOf(e.target);
      const dr = latest.current.draft;
      if (!el || !dr || restoring.current || !editing()) return;
      const path = pathOf(el);
      // The template writes "Present" or "Name" where the text is empty: the text becomes what is stored.
      const stored = getText(dr.content, path) ?? '';
      const now = plain(el.textContent);
      const originals: Record<string, string> = {};
      for (const p of [path, ...withOf(el)]) originals[p] = getText(dr.content, p) ?? '';
      focusRec.current = { path, original: stored, originals, shown: now !== stored ? now : undefined };
      latest.current.onEnter?.(path);
      if (now !== stored) {
        // Not in this task: the click that gave the focus sets the cursor after the focus event, and
        // WebKit would put it in the neighbouring text if this one were gone by then.
        setTimeout(() => {
          const rec = focusRec.current;
          if (!rec || rec.path !== path || d.activeElement !== el || plain(el.textContent) !== now) return;
          el.textContent = stored;
          setEmpty(el);
          setCaret(d, el, 'end');
        }, 0);
      }
    });

    on<FocusEvent>('focusout', (e) => {
      const el = editOf(e.target);
      const rec = focusRec.current;
      if (!el || !rec || restoring.current || rec.path !== pathOf(el)) return;
      focusRec.current = null;
      const text = plain(el.textContent);
      const changed = text !== rec.original && text !== rec.shown;
      if (!changed && rec.shown !== undefined) {
        el.textContent = rec.shown;
        setEmpty(el);
      }
      latest.current.onLeave?.(rec.path, changed);
    });

    on<Event>('input', (e) => {
      const el = editOf(e.target);
      if (!el || !editing()) return;
      setEmpty(el);
      latest.current.onText?.([pathOf(el), ...withOf(el)], plain(el.textContent));
    });

    on<InputEvent>('beforeinput', (e) => {
      if (!editing() || !editOf(e.target)) return;
      const type = e.inputType ?? '';
      if (type === 'historyUndo') {
        e.preventDefault();
        latest.current.onUndo?.();
      } else if (type === 'historyRedo') {
        e.preventDefault();
        latest.current.onRedo?.();
      } else if (
        type.startsWith('format') ||
        type === 'insertParagraph' ||
        type === 'insertLineBreak' ||
        type === 'insertFromDrop' ||
        type === 'deleteByDrag' ||
        type === 'insertFromPaste' ||
        type === 'insertFromPasteAsQuotation'
      ) {
        e.preventDefault();
      }
    });

    on<KeyboardEvent>('keydown', (e) => {
      if (!editing() || e.isComposing) return;
      const key = (e.key ?? '').toLowerCase();
      if ((e.ctrlKey || e.metaKey) && !e.altKey && (key === 'z' || key === 'y')) {
        e.preventDefault();
        if (key === 'y' || e.shiftKey) latest.current.onRedo?.();
        else latest.current.onUndo?.();
        return;
      }
      const el = editOf(e.target);
      if (!el) return;
      if (key === 'enter') {
        e.preventDefault(); // the next stage makes the next bullet
      } else if (key === 'escape') {
        const rec = focusRec.current;
        if (rec && rec.path === pathOf(el)) {
          e.preventDefault();
          el.textContent = rec.original;
          setEmpty(el);
          // Each position gets its own earlier text back; what was not changed stays as it is.
          const content = latest.current.draft?.content;
          for (const [p, original] of Object.entries(rec.originals)) {
            if ((getText(content, p) ?? '') !== original) latest.current.onText?.([p], original);
          }
          el.blur();
        }
      }
    });

    on<ClipboardEvent>('paste', (e) => {
      const el = editOf(e.target);
      if (!el || !editing()) return;
      e.preventDefault();
      const text = (e.clipboardData?.getData('text/plain') ?? '').replace(/\s+/g, ' ');
      if (text) insertText(d, el, text);
    });

    for (const type of ['dragstart', 'dragenter', 'dragover', 'drop']) {
      on<DragEvent>(type, (e) => {
        if (editing()) e.preventDefault();
      });
    }

    on<Event>('compositionstart', () => {
      composing.current = true;
    });
    on<Event>('compositionend', () => {
      composing.current = false;
      if (pending.current !== null) {
        const next = pending.current;
        pending.current = null;
        apply(next);
      }
    });

    // The height follows the document when its width or its fonts change it.
    let observer: ResizeObserver | undefined;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(measureNow);
      observer.observe(root);
    }
    void d.fonts?.ready.then(measureNow);

    // What was asked of the editing before the document was there.
    mark(d, editing(), latest.current.draft?.shape, plaintext.current);
    const { draft: dr, drawnFor } = latest.current;
    if (dr && drawnFor !== undefined) syncTexts(d, drawnFor, dr.content);
    lastContent.current = dr?.content;
    if (pending.current !== null && !composing.current) {
      const next = pending.current;
      pending.current = null;
      apply(next);
    }

    cleanup.current = () => {
      for (const [type, fn] of listeners) d.removeEventListener(type, fn as EventListener);
      observer?.disconnect();
      doc.current = null;
    };
  }, [apply]);

  // React may run an effect's cleanup and the effect again without a new load (StrictMode does, in
  // development). The load can come before that, and the page would be left without its listeners:
  // what is typed would be seen and never heard.
  useEffect(() => {
    if (wasLoaded.current && !doc.current) attach();
    return () => {
      cleanup.current?.();
      cleanup.current = null;
    };
  }, [attach]);

  // A later html is put in place; one without the policy is refused, whenever it comes.
  useLayoutEffect(() => {
    if (html === shown.current) {
      pending.current = null;
      setRefused(false);
      return;
    }
    if (!hasPolicyFirst(html)) {
      setRefused(true);
      return;
    }
    setRefused(false);
    if (composing.current || !doc.current) pending.current = html;
    else apply(html);
  }, [html, apply]);

  // The draft changed: texts that are not what the document shows, marks, locking.
  const content = draft?.content;
  const shape = draft?.shape;
  const canEdit = !!draft && !!props.onText && !locked;
  useLayoutEffect(() => {
    const d = doc.current;
    if (!d || !d.body) return;
    mark(d, canEdit, shape, plaintext.current);
    if (draft && lastContent.current !== content) syncTexts(d, lastContent.current, content);
    lastContent.current = content;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [content, shape, canEdit]);

  const focusPath = props.focusPath;
  useEffect(() => {
    const d = doc.current;
    if (!d || !focusPath) return;
    const el = findEdit(d, focusPath.path);
    if (!el) return;
    el.focus();
    setCaret(d, el, 'end');
    el.scrollIntoView?.({ block: 'nearest' });
  }, [focusPath]);

  if (first.current === null) {
    return (
      <p role="alert" className="text-sm text-muted-foreground">
        This page cannot be shown.
      </p>
    );
  }

  return (
    <>
      {refused && (
        <p role="alert" className="p-2 text-sm text-muted-foreground">
          The new page cannot be shown.
        </p>
      )}
      <iframe
        ref={ref}
        title={title}
        sandbox="allow-same-origin allow-scripts"
        srcDoc={first.current}
        onLoad={attach}
        scrolling="no"
        className="block w-full border-0 bg-white"
        style={{ height: height || undefined, minHeight: height ? undefined : 400 }}
      />
    </>
  );
}
