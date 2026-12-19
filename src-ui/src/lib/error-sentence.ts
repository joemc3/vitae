// A sentence for a person from a failed request. `detail` is shown only when
// it is a plain sentence: the framework's 422 has a list, a proxy's page has HTML.
export function errorSentence(err: unknown, fallback: string): string {
  const res = (err as { response?: { status?: number; data?: { detail?: unknown } } } | null)
    ?.response;
  if (!res) return 'The server could not be reached. Check your connection and try again.';
  const detail = res.data?.detail;
  if (typeof detail === 'string' && detail.trim()) return detail;
  if (res.status === 413) return 'That is too much text to send. Make it shorter and try again.';
  if (res.status === 502 || res.status === 503 || res.status === 504) {
    return 'The server did not answer in time. Wait a moment and try again.';
  }
  return fallback;
}
