import type { DocumentResponse } from '@/types/api';
import type { ChosenDocument } from '@/types/resume';

/** Said when the second choice is greyed because no model is set up. */
export const NO_MODEL = 'No AI model is set up. Add a key and choose a model in Settings.';

/** The ids of a remembered choice; null is the whole profile. */
export function idsOf(documents: ChosenDocument[] | null | undefined): string[] | null {
  return documents ? documents.map((d) => d.id) : null;
}

/** The ticked ids that are not in the list of documents any more. Nothing is gone before the list is loaded. */
export function goneIds(value: string[] | null, list: DocumentResponse[] | undefined): string[] {
  if (!value || !list) return [];
  const have = new Set(list.map((d) => d.id));
  return value.filter((id) => !have.has(id));
}

export function goneSentence(n: number): string {
  return n === 1
    ? 'One of the documents chosen last time has been deleted. Untick it, or choose again.'
    : `${n} of the documents chosen last time have been deleted. Untick them, or choose again.`;
}

/**
 * Whether a choice can be sent: the whole profile always; documents only when some are ticked, a model
 * is set up, the list is loaded and none of the ticked is gone. An unusable choice is never turned into
 * the whole profile here: the person does that.
 */
export function choiceCanBeSent(
  value: string[] | null,
  list: DocumentResponse[] | undefined,
  noModel: boolean
): boolean {
  if (value === null) return true;
  return value.length > 0 && !noModel && !!list && goneIds(value, list).length === 0;
}

export function sameIds(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((x) => b.includes(x));
}

/** The same last choice (null is none), whatever the order. */
export function sameChoice(a: string[] | null, b: string[] | null): boolean {
  if (a === null || b === null) return a === b;
  return sameIds(a, b);
}

export function statusOf(err: unknown): number | undefined {
  return (err as { response?: { status?: number } } | null)?.response?.status;
}
