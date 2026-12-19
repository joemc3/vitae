// A draft of a resume or site that is not saved is kept in the tab's own storage under the
// person's id, so that a reload or a sign-in that ran out does not lose typed text. Only a draft
// that has something to lose is stored; undo steps are not. Storage that is full or forbidden is
// ignored: the drafts then live only in memory.
import { fits, hasUnsaved, startDraft, type DraftState, type Shape } from '@/components/page-editor/draft';

const PREFIX = 'vitae.draft.';
export type DraftKind = 'resume' | 'site';
export type Drafts = Record<string, DraftState>;

/** `resume:<id>` is how the app names a draft; the stored name has the person and a dot instead. */
export const draftKey = (kind: DraftKind, id: string) => `${kind}:${id}`;

function store(): Storage | null {
  try {
    return globalThis.sessionStorage ?? null;
  } catch {
    return null;
  }
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

function storedName(personId: string, key: string): string {
  const [kind, ...id] = key.split(':');
  return `${PREFIX}${personId}.${kind}.${id.join(':')}`;
}

function parse(shape: Shape, raw: string | null): DraftState | null {
  try {
    const v: unknown = JSON.parse(raw ?? 'null');
    if (!isObject(v) || !isObject(v.base) || typeof v.base.revision !== 'number' || !Number.isInteger(v.base.revision)) return null;
    if (!fits(shape, v.base.content) || !fits(shape, v.now)) return null;
    const unanswered = v.unanswered ?? null;
    if (unanswered !== null && !fits(shape, unanswered)) return null;
    return {
      ...startDraft(shape, { content: v.base.content, revision: v.base.revision }),
      now: v.now,
      unanswered,
      conflict: v.conflict === true,
    };
  } catch {
    return null;
  }
}

/** Another person's drafts are removed here, never shown; one that does not fit the shape is dropped. */
export function loadDrafts(personId: string, shapes: Partial<Record<DraftKind, Shape>>): Drafts {
  const s = store();
  if (!s) return {};
  const drafts: Drafts = {};
  try {
    const mine = `${PREFIX}${personId}.`;
    for (const name of Object.keys(s)) {
      if (!name.startsWith(PREFIX)) continue;
      if (!name.startsWith(mine)) {
        s.removeItem(name);
        continue;
      }
      const [kind, ...id] = name.slice(mine.length).split('.');
      const shape = shapes[kind as DraftKind];
      const draft = shape && id.length ? parse(shape, s.getItem(name)) : null;
      if (draft && hasUnsaved(draft)) drafts[draftKey(kind as DraftKind, id.join('.'))] = draft;
      else s.removeItem(name);
    }
  } catch {
    // forbidden
  }
  return drafts;
}

/** Makes the storage hold exactly the drafts that have something to lose. */
export function storeDrafts(personId: string, drafts: Drafts) {
  const s = store();
  if (!s) return;
  try {
    const wanted = new Map<string, string>();
    for (const [key, d] of Object.entries(drafts)) {
      if (!hasUnsaved(d)) continue;
      wanted.set(
        storedName(personId, key),
        JSON.stringify({ base: d.base, now: d.now, unanswered: d.unanswered, conflict: d.conflict })
      );
    }
    const mine = `${PREFIX}${personId}.`;
    for (const name of Object.keys(s)) if (name.startsWith(mine) && !wanted.has(name)) s.removeItem(name);
    for (const [name, text] of wanted) {
      try {
        s.setItem(name, text);
      } catch {
        // Full. The older value would come back after a reload without a word: it goes, and
        // one more try; if that fails too, this draft lives in memory only.
        try {
          s.removeItem(name);
          s.setItem(name, text);
        } catch {
          // memory only
        }
      }
    }
  } catch {
    // forbidden
  }
}

/** An explicit log out: nobody's drafts stay. */
export function clearStoredDrafts() {
  const s = store();
  if (!s) return;
  try {
    for (const name of Object.keys(s)) if (name.startsWith(PREFIX)) s.removeItem(name);
  } catch {
    // forbidden
  }
}
