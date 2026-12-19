import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { keepClear, revealIn } from './keep-clear';
import { getText, isLinePath, labelOf, type Shape } from './draft';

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

/** Typing while the page shown is not the draft's: it goes to the draft, at the place the hook holds. */
export type HeldEvent =
  | { kind: 'insert'; text: string }
  | { kind: 'back'; word: boolean; repeat: boolean }
  | { kind: 'forward'; word: boolean }
  | { kind: 'enter' }
  | { kind: 'caret'; to: 'start' | 'end' | 'left' | 'right' };

/** Keys that move the cursor inside a text, as the held typing knows them. Up and down do nothing meanwhile. */
function caretKey(e: KeyboardEvent, key: string): 'start' | 'end' | 'left' | 'right' | 'none' | null {
  if (key === 'home') return 'start';
  if (key === 'end') return 'end';
  if (key === 'arrowup' || key === 'arrowdown') return 'none';
  if (key === 'arrowleft') return e.metaKey ? 'start' : 'left';
  if (key === 'arrowright') return e.metaKey ? 'end' : 'right';
  return null;
}

// The picture the document came with (a transparent one) is kept, so that no photo can be put back.
function putPhoto(doc: Document, url: string | null | undefined) {
  for (const img of Array.from(doc.querySelectorAll<HTMLImageElement>('img[data-photo]'))) {
    if (url) {
      if (!img.hasAttribute('data-photo-was')) img.setAttribute('data-photo-was', img.getAttribute('src') ?? '');
      if (img.getAttribute('src') !== url) img.setAttribute('src', url);
    } else if (img.hasAttribute('data-photo-was')) {
      img.setAttribute('src', img.getAttribute('data-photo-was') ?? '');
      img.removeAttribute('data-photo-was');
    }
  }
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
  /** The cursor came into a text; `paths` are all the places it writes to. */
  onEnter?: (path: string, paths: string[]) => void;
  /** The cursor left a text; `changed` says whether it differs from when the cursor came in. */
  onLeave?: (path: string, changed: boolean, paths: string[]) => void;
  onUndo?: () => void;
  onRedo?: () => void;
  /** Puts the cursor in a text, at a place in it (a new `n` does it again). */
  focusPath?: { path: string; at?: number | 'end'; n: number } | null;
  /** Enter in a line, with what is selected. */
  onSplit?: (path: string, start: number, end: number) => void;
  /** Backspace in an empty line. */
  onRemoveLine?: (path: string) => void;
  /** Alt+Up and Alt+Down in a text. */
  onMove?: (path: string, dir: -1 | 1, caret?: number | 'end') => void;
  /** Filled in by the frame: where the caret is in the text that has it. */
  getCaret?: { current: (() => number | null) | null };
  /** What stays on the screen over the page, above and below: the cursor is kept clear of both. */
  above?: { current: HTMLElement | null };
  below?: { current: HTMLElement | null };
  /** Filled in by the frame: ends the word an input method is in the middle of, the cursor staying where it is. */
  finishWord?: { current: (() => void) | null };
  /** Alt+F10: to the strip above the page. */
  onToolbar?: () => void;
  /** A place with nothing in it was asked to be filled (`data-add`). */
  onAdd?: (section: string) => void;
  /** The person's photo as an address made with `URL.createObjectURL`: put into `img[data-photo]`. */
  photo?: string | null;
  /** The page `html` is really in the document now (also when it was already). */
  onDrawn?: (html: string) => void;
  /** The page shown is not the draft's yet: what is typed goes to `onHeld`, nothing into the page. */
  holding?: boolean;
  onHeld?: (e: HeldEvent) => void;
  /** A press on another text while holding; false when it is not certain where that text is now. */
  onHeldPress?: (path: string, at: number | 'end', viaFocus?: boolean) => boolean;
  /** The page shown is not there yet and nothing can be typed into it: it is dimmed, like while an answer is awaited. */
  waiting?: boolean;
  /** An answer is being waited for: nothing can be edited, holding included. Marks and layout stay; the page is a little dimmed. */
  frozen?: boolean;
  /** The texts a change made: tinted until it is null. */
  tinted?: { paths: string[] } | null;
  /** Filled in by the frame: scrolls to the first tinted text (only when none can be seen, when asked so). */
  reveal?: { current: ((onlyIfNoneSeen: boolean) => void) | null };
  /** The item a button of the strip is about: its `data-item` or its line. */
  highlight?: { path: string; danger?: boolean } | null;
}

const STYLE_ID = 'vitae-editor-style';
const TINT_ID = 'vitae-tint-style';
// A soft background: it takes no room and moves nothing. It is not part of any text, so it is never copied.
const TINT_CSS = `[data-tint] { background-color: rgba(250, 204, 21, 0.3); border-radius: 2px; box-decoration-break: clone; -webkit-box-decoration-break: clone; }`;
const FROZEN_CSS = `[data-frozen] [data-edit] { cursor: default; } [data-frozen] [data-edit]:hover { outline-color: transparent; }`;
// Nothing here may move the layout: outlines take no room, and an empty text only shows its name.
const EDITOR_CSS = `
[data-edit] { cursor: text; outline: 1px solid transparent; outline-offset: 1px; white-space: pre-wrap; }
[data-edit]:hover { outline-color: rgba(37, 99, 235, 0.45); }
[data-edit]:focus { outline-color: #2563eb; caret-color: currentColor; }
[data-edit][data-empty] { display: inline-block; min-width: 1ch; min-height: 1em; vertical-align: baseline; }
[data-edit][data-empty]::before { content: attr(data-hint); color: #9ca3af; font-style: italic; }
@media (prefers-reduced-motion: no-preference) { [data-edit] { transition: outline-color 0.12s ease; } }
[data-hl] { outline: 2px solid #2563eb; outline-offset: 2px; }
[data-hl="danger"] { outline-color: #dc2626; }
[data-add] { margin: 6px 0; }
[data-add-button] { font: 12px/1.4 system-ui, sans-serif; color: #6b7280; background: transparent; border: 1px dashed transparent; border-radius: 4px; padding: 2px 8px; cursor: pointer; }
[data-add-button]:hover, [data-add-button]:focus { outline: none; border-color: #9ca3af; color: #374151; }
[data-add-button][aria-disabled="true"] { cursor: default; opacity: 0.5; border-color: transparent; }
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
function mark(
  doc: Document,
  editing: boolean,
  shape: Shape | undefined,
  plaintext: boolean,
  adding: 'off' | 'on' | 'disabled' = 'off',
  frozen = false,
  tint: string[] | null = null
) {
  const styled = editing || frozen;
  const style = doc.getElementById(STYLE_ID);
  if (styled && !style) {
    const s = doc.createElement('style');
    s.id = STYLE_ID;
    s.setAttribute('data-editor', '');
    s.textContent = EDITOR_CSS + FROZEN_CSS;
    doc.head.appendChild(s);
  } else if (!styled && style) style.remove();
  doc.documentElement.toggleAttribute('data-frozen', frozen);
  const tintStyle = doc.getElementById(TINT_ID);
  if (tint && !tintStyle) {
    const s = doc.createElement('style');
    s.id = TINT_ID;
    s.setAttribute('data-editor', '');
    s.textContent = TINT_CSS;
    doc.head.appendChild(s);
  } else if (!tint && tintStyle) tintStyle.remove();
  const tinted = new Set(tint ?? []);

  const put = (el: Element, name: string, value: string) => {
    if (el.getAttribute(name) !== value) el.setAttribute(name, value);
  };
  for (const el of Array.from(doc.querySelectorAll('[data-edit]'))) {
    // The tint follows the content: a text is tinted when its own path, or one it is also written to, is among them.
    const hit = tinted.size > 0 && [pathOf(el), ...withOf(el)].some((p) => tinted.has(p));
    if (hit !== el.hasAttribute('data-tint')) el.toggleAttribute('data-tint', hit);
    if (styled && shape) {
      const label = labelOf(shape, pathOf(el));
      put(el, 'contenteditable', editing ? (plaintext ? 'plaintext-only' : 'true') : 'false');
      put(el, 'role', 'textbox');
      put(el, 'aria-label', label);
      put(el, 'spellcheck', 'true');
      put(el, 'data-hint', label.includes(', ') ? label.slice(label.lastIndexOf(', ') + 2) : label);
      setEmpty(el);
    } else {
      for (const name of ['contenteditable', 'role', 'aria-label', 'spellcheck', 'data-hint', 'data-empty']) el.removeAttribute(name);
    }
  }

  // The places of sections with nothing in them get a button; not in a page that is only shown.
  for (const place of Array.from(doc.querySelectorAll('[data-add]'))) {
    const section = place.getAttribute('data-add') ?? '';
    const word = shape?.sections[section]?.label.toLowerCase();
    let button = place.querySelector<HTMLButtonElement>('button[data-add-button]');
    if (adding === 'off' || !word) {
      button?.remove();
      continue;
    }
    if (!button) {
      button = doc.createElement('button');
      button.type = 'button';
      button.setAttribute('data-add-button', '');
      place.appendChild(button);
    }
    const label = `+ Add ${word}`;
    if (button.textContent !== label) button.textContent = label;
    // Not `disabled`: a disabled button drops the focus, and the keys typed meanwhile would be lost.
    button.setAttribute('aria-disabled', adding === 'disabled' ? 'true' : 'false');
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

// Where the cursor is in the frame's own window, or the text it is in when that cannot be had.
function cursorBox(doc: Document, el: HTMLElement): { top: number; bottom: number } | null {
  const s = doc.getSelection();
  if (s?.focusNode && el.contains(s.focusNode)) {
    const r = doc.createRange();
    r.setStart(s.focusNode, s.focusOffset);
    r.collapse(true);
    const own = r.getClientRects?.()[0];
    if (own && own.height > 0) return own;
    // Some browsers give no box for a place between two letters: then the letter before it.
    if (s.focusNode.nodeType === 3 && s.focusOffset > 0) {
      r.setStart(s.focusNode, s.focusOffset - 1);
      const letter = Array.from(r.getClientRects?.() ?? []).pop();
      if (letter && letter.height > 0) return letter;
    }
  }
  // In a text of many lines it is not known which one: better no scrolling than the wrong way.
  const whole = el.getBoundingClientRect();
  return whole.height < 80 ? whole : null;
}

// How far each scrolling ancestor of the frame is scrolled, to put it back after the page is replaced.
function scrollsAround(frame: HTMLElement | null): [Element, number][] {
  const out: [Element, number][] = [];
  for (let el: Element | null = frame; el; el = el.parentElement) if (el.scrollTop > 0) out.push([el, el.scrollTop]);
  return out;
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
  const [attached, setAttached] = useState(false);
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

  // While holding, the page is not the draft's but the cursor's text stays editable, so that it keeps the focus.
  const editing = () => !!latest.current.draft && !!latest.current.onText && !latest.current.frozen && (!latest.current.locked || !!latest.current.holding);
  const adding = (): 'off' | 'on' | 'disabled' => {
    const l = latest.current;
    if (!l.draft || !l.onText || !l.onAdd) return 'off';
    return l.locked || l.holding || l.frozen ? 'disabled' : 'on';
  };
  // Only a page that is the draft's can be tinted: while a new one is awaited its indexes are not.
  const tint = () => {
    const l = latest.current;
    return l.tinted && !l.holding && !l.locked ? l.tinted.paths : null;
  };
  const plaintext = useRef(true);
  const handledEnter = useRef(false);
  /** A composition that began while holding: its text is the target's, whatever has happened since. */
  const composeHeld = useRef(false);
  /** What had the focus when holding began: the focus goes back to it. */
  const heldFocus = useRef<Element | null>(null);
  /** When the cursor was last put or used: the page follows it then, and not when somebody scrolls away. */
  const cursorUsed = useRef(0);
  const showCursor = useRef(() => {
    const d = doc.current;
    const el = d && editOf(d.activeElement);
    const box = d && el ? cursorBox(d, el) : null;
    if (box && ref.current) keepClear(ref.current, box, latest.current.above?.current, latest.current.below?.current);
  }).current;
  /** Makes the record of the text the cursor is in anew from the present draft, and tells the hook. */
  const begin = useRef<(el: HTMLElement) => void>(() => {});

  // A new document, or new texts: marks, then texts.
  const apply = useCallback((newHtml: string) => {
    const d = doc.current;
    if (!d || !d.body) return;
    const { draft: dr, drawnFor } = latest.current;
    // Only while the cursor really is in a text: the focus may have gone to a button around the page.
    const active = focusRec.current ? editOf(d.activeElement) : null;
    const activePath = active && pathOf(active) === focusRec.current?.path ? pathOf(active) : null;
    const caret = active ? caretOf(d, active) : null;
    const scrolls = scrollsAround(ref.current);

    restoring.current = true;
    try {
      replaceDocument(d, newHtml);
      mark(d, editing(), dr?.shape, plaintext.current, adding(), !!latest.current.frozen, tint());
      putPhoto(d, latest.current.photo);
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
    for (const [el, top] of scrolls) if (el.scrollTop !== top) el.scrollTop = top;
    latest.current.onDrawn?.(newHtml);
  }, []);

  const attach = useCallback(() => {
    cleanup.current?.();
    cleanup.current = null;
    const d = ref.current?.contentDocument;
    const root = d?.documentElement;
    if (!d || !root) return;
    doc.current = d;
    wasLoaded.current = true;
    const caretRef = latest.current.getCaret;
    if (caretRef) {
      caretRef.current = () => {
        const el = editOf(d.activeElement);
        return el ? caretOf(d, el)?.start ?? null : null;
      };
    }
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
    // A press on the button does not take the cursor out of a text; nothing is pressed while waiting.
    on<MouseEvent>('mousedown', (e) => {
      if (latest.current.holding && editing()) {
        // The cursor goes to the text that is pressed, and so does what is typed next.
        const el = editOf(e.target);
        if (el && latest.current.onHeldPress?.(pathOf(el), 'end')) heldFocus.current = el;
        else e.preventDefault();
        return;
      }
      if ((e.target as Element | null)?.closest?.('button[data-add-button]') && editOf(d.activeElement)) e.preventDefault();
    });
    on<MouseEvent>('click', (e) => {
      const pressed = latest.current.holding ? editOf(e.target) : null;
      if (pressed && pressed === heldFocus.current) {
        // Where in the text is known only now.
        const caret = caretOf(d, pressed);
        if (caret) latest.current.onHeldPress?.(pathOf(pressed), caret.start);
        return;
      }
      const button = (e.target as Element | null)?.closest?.('button[data-add-button]') as HTMLButtonElement | null;
      if (!button || button.getAttribute('aria-disabled') === 'true' || !editing()) return;
      const section = button.parentElement?.getAttribute('data-add');
      if (section) latest.current.onAdd?.(section);
    });

    on<FocusEvent>('focusin', (e) => {
      const el = editOf(e.target);
      const dr = latest.current.draft;
      if (latest.current.holding && !restoring.current) {
        // A press or Tab on another text does nothing while the new page is awaited: the cursor stays where it is.
        const back = heldFocus.current as HTMLElement | null;
        // With no text to type into yet, a text that takes the focus (Tab) is taken if it is certain which one it is.
        if (el && el !== back && latest.current.onHeldPress?.(pathOf(el), 'end', true)) {
          heldFocus.current = el;
          return;
        }
        if (back && back !== e.target && d.contains(back)) back.focus({ preventScroll: true });
        else if (!back && el) el.blur();
        return;
      }
      if (!el || !dr || restoring.current || !editing()) return;
      begin.current(el);
    });
    begin.current = (el) => {
      const dr = latest.current.draft;
      if (!dr) return;
      const path = pathOf(el);
      // The template writes "Present" or "Name" where the text is empty: the text becomes what is stored.
      const stored = getText(dr.content, path) ?? '';
      const now = plain(el.textContent);
      const originals: Record<string, string> = {};
      for (const p of [path, ...withOf(el)]) originals[p] = getText(dr.content, p) ?? '';
      focusRec.current = { path, original: stored, originals, shown: now !== stored ? now : undefined };
      latest.current.onEnter?.(path, [path, ...withOf(el)]);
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
    };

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
      latest.current.onLeave?.(rec.path, changed, Object.keys(rec.originals));
    });

    on<Event>('input', (e) => {
      const el = editOf(e.target);
      if (!el || !editing() || latest.current.holding || composeHeld.current) return;
      setEmpty(el);
      latest.current.onText?.([pathOf(el), ...withOf(el)], plain(el.textContent));
      cursorUsed.current = Date.now();
      showCursor();
    });
    // Arrows and Tab: the browser shows the cursor at the very edge, under the bar.
    on<KeyboardEvent>('keyup', (e) => {
      if (!latest.current.holding && /^(Arrow|Home|End|Page|Tab)/.test(e.key)) showCursor();
    });

    // Enter in a line: the line is split where the selection is.
    const enter = (el: HTMLElement) => {
      const path = pathOf(el);
      if (latest.current.holding) {
        latest.current.onHeld?.({ kind: 'enter' });
        return;
      }
      if (!isLinePath(latest.current.draft?.shape ?? { sections: {}, redraw: () => false }, path)) return;
      const length = plain(el.textContent).length;
      const caret = caretOf(d, el) ?? { start: length, end: length };
      latest.current.onSplit?.(path, caret.start, caret.end);
    };

    on<InputEvent>('beforeinput', (e) => {
      const target = editOf(e.target);
      if (!editing() || !target) return;
      const type = e.inputType ?? '';
      if (latest.current.holding && type !== 'historyUndo' && type !== 'historyRedo') {
        // An input method's composition cannot be prevented: its text is taken when it ends.
        if (type === 'insertCompositionText' || e.isComposing) return;
        e.preventDefault();
        const held = latest.current.onHeld;
        if (!held) return;
        if (type === 'insertParagraph' || type === 'insertLineBreak') {
          if (!handledEnter.current) held({ kind: 'enter' });
        } else if (type === 'deleteContentBackward' || type === 'deleteWordBackward' || type === 'deleteSoftLineBackward') {
          held({ kind: 'back', word: type !== 'deleteContentBackward', repeat: false });
        } else if (type === 'deleteContentForward' || type === 'deleteWordForward') {
          held({ kind: 'forward', word: type === 'deleteWordForward' });
        } else if (type.startsWith('insert')) {
          const text = plain(e.data ?? e.dataTransfer?.getData('text/plain') ?? '').replace(/\s+/g, ' ');
          if (text) held({ kind: 'insert', text });
        }
        return;
      }
      if ((type === 'insertParagraph' || type === 'insertLineBreak') && !latest.current.holding) {
        e.preventDefault();
        if (!handledEnter.current) enter(target);
        return;
      }
      if (type === 'historyUndo') {
        e.preventDefault();
        latest.current.onUndo?.();
      } else if (type === 'historyRedo') {
        e.preventDefault();
        latest.current.onRedo?.();
      } else if (
        type.startsWith('format') ||
        type === 'insertFromDrop' ||
        type === 'deleteByDrag' ||
        type === 'insertFromPaste' ||
        type === 'insertFromPasteAsQuotation'
      ) {
        e.preventDefault();
      }
    });

    on<KeyboardEvent>('keydown', (e) => {
      // The Enter that confirms a conversion arrives after the composition in WebKit, with keyCode 229.
      if (!editing() || e.isComposing || e.keyCode === 229) return;
      const key = (e.key ?? '').toLowerCase();
      if (key === 'tab' && latest.current.holding) {
        e.preventDefault();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.altKey && (key === 'z' || key === 'y')) {
        e.preventDefault();
        if (key === 'y' || e.shiftKey) latest.current.onRedo?.();
        else latest.current.onUndo?.();
        return;
      }
      if (key === 'f10' && e.altKey) {
        e.preventDefault();
        latest.current.onToolbar?.();
        return;
      }
      const moves = latest.current.holding && !e.altKey ? caretKey(e, key) : null;
      if (moves) {
        e.preventDefault();
        if (moves !== 'none') latest.current.onHeld?.({ kind: 'caret', to: moves });
        return;
      }
      const el = editOf(e.target);
      if (!el) {
        // Waiting for a new view with the focus on no text (a button of the page): what is typed is not lost.
        if (latest.current.holding && !e.ctrlKey && !e.metaKey) {
          // A button is pressed before the wait begins: after that only a key still held down (a
          // repeat) belongs to the press, and a new Space is a space.
          const onButton = !!(e.target as Element | null)?.closest?.('button');
          const held = latest.current.onHeld;
          if (onButton && e.repeat && (e.key === ' ' || key === 'enter')) e.preventDefault();
          else if (e.key.length === 1) {
            e.preventDefault();
            held?.({ kind: 'insert', text: e.key });
          } else if (key === 'backspace') {
            e.preventDefault();
            held?.({ kind: 'back', word: e.altKey, repeat: e.repeat });
          } else if (key === 'delete') {
            e.preventDefault();
            held?.({ kind: 'forward', word: e.altKey });
          } else if (key === 'enter' && !e.repeat) {
            e.preventDefault();
            held?.({ kind: 'enter' });
          }
        }
        return;
      }
      const holding = !!latest.current.holding;
      if (e.altKey && (key === 'arrowup' || key === 'arrowdown') && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        if (!holding) latest.current.onMove?.(pathOf(el), key === 'arrowup' ? -1 : 1, caretOf(d, el)?.start ?? 'end');
      } else if (key === 'enter') {
        e.preventDefault();
        handledEnter.current = true;
        setTimeout(() => (handledEnter.current = false), 0);
        enter(el);
      } else if (holding && (key === 'backspace' || key === 'delete')) {
        e.preventDefault();
        const word = e.ctrlKey || e.altKey;
        if (key === 'backspace') latest.current.onHeld?.({ kind: 'back', word, repeat: e.repeat });
        else latest.current.onHeld?.({ kind: 'forward', word });
      } else if (
        key === 'backspace' && !e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey &&
        plain(el.textContent) === '' &&
        isLinePath(latest.current.draft?.shape ?? { sections: {}, redraw: () => false }, pathOf(el))
      ) {
        e.preventDefault();
        latest.current.onRemoveLine?.(pathOf(el));
      } else if (key === 'escape' && !holding) {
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
      if (!text) return;
      if (latest.current.holding) latest.current.onHeld?.({ kind: 'insert', text });
      else insertText(d, el, text);
    });

    for (const type of ['dragstart', 'dragenter', 'dragover', 'drop']) {
      on<DragEvent>(type, (e) => {
        if (editing()) e.preventDefault();
      });
    }

    on<Event>('compositionstart', () => {
      composing.current = true;
      composeHeld.current = !!latest.current.holding;
    });
    on<CompositionEvent>('compositionend', (e) => {
      composing.current = false;
      const el = editOf(e.target);
      const given = composeHeld.current;
      composeHeld.current = false;
      if (given && el && editing()) {
        // What was composed goes to the draft at the cursor's place; the page shows what it showed.
        if (e.data) latest.current.onHeld?.({ kind: 'insert', text: plain(e.data) });
        el.textContent = getText(lastContent.current, pathOf(el)) ?? '';
        setEmpty(el);
      }
      if (pending.current !== null) {
        const next = pending.current;
        pending.current = null;
        flushSync(() => apply(next));
      }
    });

    // Leaving the text and coming back is what ends a word; nobody is told, since the cursor stays.
    const finish = latest.current.finishWord;
    if (finish) {
      finish.current = () => {
        const el = editOf(d.activeElement);
        if (!composing.current || !el) return;
        const next = pending.current;
        pending.current = null;
        const was = restoring.current;
        restoring.current = true;
        try {
          el.blur();
          const caret = caretOf(d, el);
          el.focus({ preventScroll: true });
          if (caret) setCaret(d, el, caret);
        } finally {
          restoring.current = was;
        }
        composing.current = false;
        if (next !== null) flushSync(() => apply(next));
      };
    }

    // The height follows the document when its width or its fonts change it.
    let observer: ResizeObserver | undefined;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(measureNow);
      observer.observe(root);
    }
    void d.fonts?.ready.then(measureNow);
    setAttached(true);

    // What was asked of the editing before the document was there.
    putPhoto(d, latest.current.photo);
    mark(d, editing(), latest.current.draft?.shape, plaintext.current, adding(), !!latest.current.frozen, tint());
    const { draft: dr, drawnFor, holding } = latest.current;
    if (!holding) {
      if (dr && drawnFor !== undefined) syncTexts(d, drawnFor, dr.content);
      lastContent.current = dr?.content;
    }
    if (pending.current !== null && !composing.current) {
      const next = pending.current;
      pending.current = null;
      apply(next);
    }

    cleanup.current = () => {
      for (const [type, fn] of listeners) d.removeEventListener(type, fn as EventListener);
      observer?.disconnect();
      if (latest.current.getCaret) latest.current.getCaret.current = null;
      if (latest.current.finishWord) latest.current.finishWord.current = null;
      doc.current = null;
    };
  }, [apply, showCursor]);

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
      latest.current.onDrawn?.(html);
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
  const frozen = !!props.frozen;
  const canEdit = !!draft && !!props.onText && !frozen && (!locked || !!props.holding);
  const adds: 'off' | 'on' | 'disabled' = !draft || !props.onText || !props.onAdd ? 'off' : locked || props.holding || frozen ? 'disabled' : 'on';
  const tintPaths = props.tinted && !props.holding && !locked ? props.tinted.paths : null;
  useLayoutEffect(() => {
    const d = doc.current;
    if (!d || !d.body) return;
    mark(d, canEdit, shape, plaintext.current, adds, frozen, tintPaths);
    // While the new view is awaited the page stays as it was: its indexes are not the draft's, and what
    // a press is meant for is read from what the page shows.
    if (props.holding) return;
    if (draft && lastContent.current !== content) syncTexts(d, lastContent.current, content);
    lastContent.current = content;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [content, shape, canEdit, adds, props.holding, frozen, tintPaths]);

  // A new photo, or none any more: the document is not drawn again for it.
  useLayoutEffect(() => {
    if (doc.current?.body) putPhoto(doc.current, props.photo);
  }, [props.photo]);

  // Scrolls to the first tinted text, as the page is laid out (the frame has no scrolling of its own).
  useEffect(() => {
    const r = props.reveal;
    if (!r) return;
    r.current = (onlyIfNoneSeen) => {
      const d = doc.current;
      const frame = ref.current;
      if (!d || !frame) return;
      const boxes = Array.from(d.querySelectorAll<HTMLElement>('[data-tint]')).map((el) => el.getBoundingClientRect());
      revealIn(frame, boxes, latest.current.above?.current, latest.current.below?.current, onlyIfNoneSeen);
    };
    return () => {
      r.current = null;
    };
  }, [props.reveal]);

  // An operation began: the old record of the cursor's text is forgotten (the text may be another one by now).
  useLayoutEffect(() => {
    if (props.holding) {
      focusRec.current = null;
      const a = doc.current?.activeElement;
      heldFocus.current = a && a !== doc.current?.body ? a : null;
    } else heldFocus.current = null;
  }, [props.holding]);

  // The item a button of the strip is about gets an outline.
  const hl = props.highlight;
  useLayoutEffect(() => {
    const d = doc.current;
    if (!d || !d.body) return;
    for (const el of Array.from(d.querySelectorAll('[data-hl]'))) el.removeAttribute('data-hl');
    if (!hl) return;
    const el =
      Array.from(d.querySelectorAll<HTMLElement>('[data-item]')).find((e) => e.getAttribute('data-item') === hl.path) ??
      findEdit(d, hl.path);
    el?.setAttribute('data-hl', hl.danger ? 'danger' : '');
  }, [hl, html]);

  // In a layout effect, after the new page is in: the cursor is in place before the next key can arrive.
  const focusPath = props.focusPath;
  useLayoutEffect(() => {
    const d = doc.current;
    if (!d || !focusPath) return;
    const el = findEdit(d, focusPath.path);
    if (!el) return;
    el.focus({ preventScroll: true });
    const at = focusPath.at ?? 'end';
    setCaret(d, el, at === 'end' ? 'end' : { start: at, end: at });
    // No focus event comes when the cursor was in a text of that path already: the record is made anew.
    if (!latest.current.holding && latest.current.draft && editing()) begin.current(el);
    cursorUsed.current = Date.now();
    showCursor();
  }, [focusPath, showCursor]);

  // The page has just grown to its new height: only now it can be scrolled as far as the cursor needs.
  useLayoutEffect(() => {
    if (Date.now() - cursorUsed.current < 1000) showCursor();
  }, [height, showCursor]);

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
        aria-busy={frozen || props.waiting || undefined}
        className={`block w-full border-0 bg-white transition-opacity${frozen || props.waiting ? ' opacity-70' : ''}`}
        // Until the listeners are on it, a press on a link would open its address in the frame.
        style={{ height: height || undefined, minHeight: height ? undefined : 400, pointerEvents: attached ? undefined : 'none' }}
      />
    </>
  );
}
