// Open Profile forms are kept in the tab's own storage under the person's id, so that a reload
// or a sign-in that ran out does not lose typed text. Storage that is full or forbidden is
// ignored: the forms then live only in memory.
import { draftOf, listOf, shownFields, type Draft, type FormState, type Problem, type Request, type SectionKey } from '@/components/profile/form-model';
import { SECTION } from '@/components/profile/section-defs';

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

const text = (v: unknown, fallback = '') => (typeof v === 'string' ? v : fallback);

// A form kept by another version of the app is completed to this one's shape, so that nothing
// in it can blank the page or print "undefined"; null when it cannot be used.
function completed(key: SectionKey, f: Record<string, unknown>): FormState | null {
  const def = SECTION[key];
  const seed = f.seed as FormState['seed'];
  const base = def.kind === 'object' ? (isObject(f.base) ? f.base : {}) : listOf(f.base);
  const index = typeof f.index === 'number' && Number.isInteger(f.index) && f.index >= 0 ? f.index : null;
  if (f.mode === 'edit' && def.kind === 'list' && (index === null || index >= listOf(base).length)) return null;
  const fresh = draftOf(def, seed);
  const draft: Draft = {};
  for (const [name, spec] of shownFields(def)) {
    const v = (f.draft as Record<string, unknown>)[name];
    draft[name] = typeof v === (spec.kind === 'bool' ? 'boolean' : 'string') ? (v as string | boolean) : fresh[name];
  }
  const place = f.place === 'first' || f.place === 'last' ? f.place : typeof f.place === 'number' && f.place >= 0 ? f.place : def.addAt;
  const problems = (Array.isArray(f.problems) ? f.problems : []).filter(
    (p): p is Problem => isObject(p) && typeof p.msg === 'string' && (p.field === null || typeof p.field === 'string')
  );
  const notes: Record<string, string> = {};
  if (isObject(f.notes)) for (const [k, v] of Object.entries(f.notes)) if (typeof v === 'string') notes[k] = v;
  const u = f.unanswered;
  const unanswered: Request | null =
    isObject(u) && 'base' in u && 'value' in u && (u.entryIndex === null || typeof u.entryIndex === 'number')
      ? (u as unknown as Request)
      : null;
  return {
    mode: f.mode as FormState['mode'],
    index: f.mode === 'edit' ? index : null,
    base,
    seed,
    target: f.target as FormState['target'],
    draft,
    place,
    problems,
    problemsVersion: typeof f.problemsVersion === 'number' ? f.problemsVersion : 0,
    notice: text(f.notice),
    notes,
    unanswered,
    notLoaded: f.notLoaded === true,
    endWas: text(f.endWas),
  };
}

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
        const kept = completed(key, f);
        if (kept) forms[key] = kept;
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
