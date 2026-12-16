// Open Profile forms are kept in the tab's own storage under the person's id, so that a reload
// or a sign-in that ran out does not lose typed text. Storage that is full or forbidden is
// ignored: the forms then live only in memory.
import type { FormState, SectionKey } from '@/components/profile/form-model';

export type Forms = Partial<Record<SectionKey, FormState>>;

const PREFIX = 'vitae.profile-forms.';
const KEYS: SectionKey[] = [
  'basics', 'skills', 'experience', 'education', 'certifications',
  'projects', 'publications', 'awards', 'volunteer', 'languages',
];

function store(): Storage | null {
  try {
    return globalThis.sessionStorage ?? null;
  } catch {
    return null;
  }
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Another person's forms are removed here, never shown. */
export function loadForms(personId: string): Forms {
  const s = store();
  if (!s) return {};
  try {
    for (const key of Object.keys(s)) {
      if (key.startsWith(PREFIX) && key !== PREFIX + personId) s.removeItem(key);
    }
    const parsed: unknown = JSON.parse(s.getItem(PREFIX + personId) ?? 'null');
    if (!isObject(parsed)) return {};
    const forms: Forms = {};
    for (const key of KEYS) {
      const f = parsed[key];
      if (isObject(f) && isObject(f.draft) && isObject(f.seed) && isObject(f.target) && (f.mode === 'new' || f.mode === 'edit')) {
        forms[key] = f as unknown as FormState;
      }
    }
    return forms;
  } catch {
    return {};
  }
}

export function storeForms(personId: string, forms: Forms) {
  const s = store();
  if (!s) return;
  try {
    if (Object.keys(forms).length === 0) s.removeItem(PREFIX + personId);
    else s.setItem(PREFIX + personId, JSON.stringify(forms));
  } catch {
    // full or forbidden
  }
}

/** An explicit log out: nobody's forms stay. */
export function clearStoredForms() {
  const s = store();
  if (!s) return;
  try {
    for (const key of Object.keys(s)) if (key.startsWith(PREFIX)) s.removeItem(key);
  } catch {
    // forbidden
  }
}
