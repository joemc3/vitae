import type { DocumentResponse } from '@/types/api';

/** Why a document cannot be chosen, or null when it can. */
export function documentProblem(d: DocumentResponse): string | null {
  if (d.status === 'processing') return 'Still being read';
  if (d.status !== 'completed') return 'Could not be read';
  if (!d.parsed_text || !d.parsed_text.trim()) return 'No text was found in it';
  return null;
}
