import React from 'react';
import type { Marks } from '../types/portfolio';

/**
 * What the editing view's renderer (edit-view/render.tsx) adds to a page, and nothing else.
 * The pages are server components with no hooks or context, so the switch is one of the
 * module: off from the start, and only the renderer turns it on, in its own process. A build
 * never does, and with it off every function here gives back what it was given, so that the
 * markup of a public page does not change by a byte.
 */
let on = false;

export function setMarks(value: boolean): void {
  on = value;
}

export function marksOn(): boolean {
  return on;
}

export interface Marked {
  marks?: Marks;
}

/** The nine lists a person's content has: the only sections that have marks and places to add. */
const LISTS = new Set([
  'skills',
  'experience',
  'projects',
  'education',
  'certifications',
  'publications',
  'awards',
  'volunteer',
  'languages',
]);

/** A mark whose text is empty. React elements are plain objects, so this is how the pages
 *  can still tell "nothing written there" from a place that only exists to be typed in. */
const empty = new WeakSet<object>();

function raw(owner: Marked, field: string): unknown {
  return (owner as unknown as Record<string, unknown>)[field];
}

function pathOf(owner: Marked | undefined, field: string): string | undefined {
  return on ? owner?.marks?.fields[field] : undefined;
}

function node(text: string, attributes: Record<string, string>): React.ReactElement {
  const element = <span {...attributes}>{text}</span>;
  if (text === '') empty.add(element);
  return element;
}

/**
 * The text of `owner[field]`, as it was given when marks are off or the field has no path
 * (a text that cannot be edited). Otherwise a span that says where the text is typed, also
 * for an empty text, so that `title && <h2>{title}</h2>` draws an empty place for a field
 * that is there and empty, and nothing for one that is missing.
 */
export function mark(owner: Marked, field: string): React.ReactNode {
  const value = raw(owner, field) as React.ReactNode;
  return markAs(owner, field, value);
}

/** `mark`, for a text the page prints differently from how it is stored ("2015-03" as "Mar 2015"). */
export function markAs(owner: Marked | undefined, field: string, shown: React.ReactNode): React.ReactNode {
  const path = pathOf(owner, field);
  if (path === undefined) return shown;
  const attributes: Record<string, string> = { 'data-edit': path };
  const shared = owner?.marks?.shared?.[field];
  if (shared && shared.length > 0) attributes['data-with'] = shared.join(' ');
  return node(typeof shown === 'string' ? shown : shown == null || shown === false ? '' : String(shown), attributes);
}

/** One line of a list field (a bullet, a technology): the field's path and the line's index. */
export function markLine(owner: Marked, field: string, index: number, text: string): React.ReactNode {
  const path = pathOf(owner, field);
  if (path === undefined) return text;
  return node(text, { 'data-edit': `${path}.${index}` });
}

type Part = readonly [Marked, string];

/**
 * Texts joined with a separator ("BSc in Maths", "Acme · 2020"). With marks off it is one
 * string, as it always was: Next writes a comment between two neighbouring texts. With marks
 * on, every part that has a place is drawn, an empty one too, with the separator between.
 */
export function joinedMarks(separator: string, ...parts: Part[]): React.ReactNode {
  const plain = parts.map(([owner, field]) => raw(owner, field) as string | undefined | null);
  const marked = parts.some(([owner, field]) => pathOf(owner, field) !== undefined);
  if (!marked) return plain.filter(Boolean).join(separator);
  const shown = parts
    .map(([owner, field], i) => ({ owner, field, text: plain[i] ?? '', there: pathOf(owner, field) !== undefined }))
    .filter((part) => part.text !== '' || part.there);
  const out: React.ReactNode[] = [];
  shown.forEach((part, i) => {
    if (i > 0) out.push(separator);
    out.push(<React.Fragment key={i}>{markAs(part.owner, part.field, part.text)}</React.Fragment>);
  });
  const fragment = <>{out}</>;
  if (shown.every((part) => part.text === '')) empty.add(fragment);
  return fragment;
}

/** Whether a node from `mark` says anything: an empty place does not. */
export function hasText(value: React.ReactNode): boolean {
  if (typeof value === 'object' && value !== null && empty.has(value)) return false;
  return Boolean(value);
}

/** The attributes of an entry: its place in the content. Spread them. */
export function item(owner: Marked | undefined): Record<string, string> {
  const place = on ? owner?.marks?.item : undefined;
  return place === undefined ? {} : { 'data-item': place };
}

/** The attribute of a section; only the nine lists are one. */
export function section(name: string): Record<string, string> {
  return on && LISTS.has(name) ? { 'data-item': name } : {};
}

/** The attribute of the element that holds an employer: the indexes of its positions. */
export function companyOf(group: Marked & { marks?: Marks }): Record<string, string> {
  const indexes = on ? group.marks?.company : undefined;
  return indexes === undefined ? {} : { 'data-company': indexes };
}

/** A section with nothing in it still has a place, for the page to offer adding to it. */
export function addPlace(name: string): React.ReactElement | null {
  return on && LISTS.has(name) ? <div data-add={name}></div> : null;
}

/** On the photo's `img`, so that the app can put the real picture in. */
export function photoMark(): Record<string, string> {
  return on ? { 'data-photo': '' } : {};
}
