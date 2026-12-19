import type { ChosenDocument, LeftOutEntry } from '@/types/resume';

const ACTIVE = ['queued', 'tailoring', 'rendering'];

function count(n: number): string {
  return `${n} ${n === 1 ? 'document' : 'documents'}`;
}

/** What a row or a page says about the documents a thing is made from; null when it has none. */
export function madeFromWords(
  documents: ChosenDocument[] | null | undefined,
  status: string
): string | null {
  if (!documents || documents.length === 0) return null;
  const n = count(documents.length);
  if (status === 'failed') return `Making it from ${n} failed.`;
  if (ACTIVE.includes(status)) return `Being made from ${n}`;
  return `Made from ${n}`;
}

export function documentNames(documents: ChosenDocument[]): string {
  return documents.map((d) => d.name).join(', ');
}

/** The sections of a profile in the order of the Profile page. */
export const LEFT_OUT_ORDER = [
  'skills',
  'experience',
  'education',
  'projects',
  'certifications',
  'publications',
  'awards',
  'volunteer',
  'languages',
];

export function groupLeftOut(entries: LeftOutEntry[]): [string, string[]][] {
  const by = new Map<string, string[]>();
  for (const e of entries) by.set(e.section, [...(by.get(e.section) ?? []), e.label]);
  const known = LEFT_OUT_ORDER.filter((s) => by.has(s));
  const other = [...by.keys()].filter((s) => !LEFT_OUT_ORDER.includes(s));
  return [...known, ...other].map((s) => [s, by.get(s)!]);
}
