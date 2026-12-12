/**
 * Document upload rules and the per-file upload loop.
 *
 * The rules come from GET /api/config (upload_extensions, max_upload_size_mb), so
 * the file picker, the hint and the size check say exactly what the API accepts.
 * Each file goes in its own request: one bad or oversized file is reported by name
 * and does not stop the others, and no request is larger than one file.
 */

export interface UploadRules {
  extensions: string[];
  maxMb: number;
}

export interface UploadFailure {
  name: string;
  reason: string;
}

export interface UploadOutcome {
  uploaded: number;
  failed: UploadFailure[];
}

function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot === -1 ? '' : name.slice(dot).toLowerCase();
}

/** "PDF, DOCX, MD" from [".pdf", ".docx", ".md"]. */
export function typeList(extensions: string[]): string {
  return extensions.map((e) => e.replace(/^\./, '').toUpperCase()).join(', ');
}

/** Why the API would refuse this file, or null if it would take it. */
export function checkFile(file: File, rules: UploadRules): string | null {
  const ext = extensionOf(file.name);
  if (!rules.extensions.includes(ext)) {
    return `this file type is not accepted (accepted: ${typeList(rules.extensions)})`;
  }
  if (file.size > rules.maxMb * 1024 * 1024) {
    return `larger than the ${rules.maxMb} MB limit`;
  }
  return null;
}

/** "name: reason", unless the reason already starts with the name (the API names the file in some refusals). */
export function failureText(failure: UploadFailure): string {
  return failure.reason.startsWith(failure.name) ? failure.reason : `${failure.name}: ${failure.reason}`;
}

/** A readable reason from a failed upload request (axios error or other). */
export function uploadErrorReason(err: unknown, rules: UploadRules): string {
  const e = err as { response?: { status?: number; data?: unknown }; message?: string };
  const status = e.response?.status;
  if (status === 413) return `larger than the ${rules.maxMb} MB limit`;
  if (status === 415) return `this file type is not accepted (accepted: ${typeList(rules.extensions)})`;
  const data = e.response?.data as { detail?: unknown } | undefined;
  if (data && typeof data.detail === 'string') return data.detail;
  return e.message || 'upload failed';
}

/** Check every file, then upload the acceptable ones one request each, in order. */
export async function uploadEach(
  files: File[],
  rules: UploadRules,
  uploadOne: (file: File) => Promise<unknown>
): Promise<UploadOutcome> {
  const failed: UploadFailure[] = [];
  let uploaded = 0;
  for (const file of files) {
    const refusal = checkFile(file, rules);
    if (refusal) {
      failed.push({ name: file.name, reason: refusal });
      continue;
    }
    try {
      await uploadOne(file);
      uploaded += 1;
    } catch (err) {
      failed.push({ name: file.name, reason: uploadErrorReason(err, rules) });
    }
  }
  return { uploaded, failed };
}
