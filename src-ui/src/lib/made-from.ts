import type { ChosenDocument, LeftOutEntry } from '@/types/resume';

const ACTIVE = ['queued', 'tailoring', 'rendering', 'generating'];

export function count(n: number): string {
  return `${n} ${n === 1 ? 'document' : 'documents'}`;
}

/** What a row or a page says about the documents a thing is made from; null when it has none. */
export function madeFromWords(
  documents: ChosenDocument[] | null | undefined,
  status: string,
  buildFrom?: string
): string | null {
  if (!documents || documents.length === 0) return null;
  const n = count(documents.length);
  // A text being published, or one whose publishing failed, is not a making from the documents.
  const making = buildFrom !== 'content';
  if (status === 'failed' && making) return `Making it from ${n} failed.`;
  if (ACTIVE.includes(status) && making) return `Being made from ${n}`;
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

/**
 * What the portfolio dialog says about the general resume visitors can still download, when documents
 * are chosen for the portfolio and that resume was not made from exactly the same ones; else null.
 */
export function offeredResumeWords(
  resumeDocuments: ChosenDocument[] | null | undefined,
  chosen: string[] | null
): string | null {
  if (chosen === null) return null;
  const head = 'Visitors can still download your newest general resume from this site.';
  if (!resumeDocuments || resumeDocuments.length === 0) {
    return `${head} It was made from your whole profile.`;
  }
  const ids = resumeDocuments.map((d) => d.id);
  if (ids.length === chosen.length && ids.every((id) => chosen.includes(id))) return null;
  const other = ids.some((id) => chosen.includes(id)) ? '' : 'other ';
  const n = `${resumeDocuments.length} ${other}${resumeDocuments.length === 1 ? 'document' : 'documents'}`;
  return `${head} It was made from ${n}: ${documentNames(resumeDocuments)}.`;
}
