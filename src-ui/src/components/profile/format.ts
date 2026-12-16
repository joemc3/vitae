// Parts that are there, joined; a missing value leaves no separator behind.
export function joinParts(parts: (string | null | undefined)[], separator = ' · '): string {
  return parts.filter(Boolean).join(separator);
}

// As the public page has it: an end date goes before "Present".
export function dateRange(
  start?: string | null,
  end?: string | null,
  current?: boolean | null
): string {
  return joinParts([start, end || (current ? 'Present' : null)], ' – ');
}
