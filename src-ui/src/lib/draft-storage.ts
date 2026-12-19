// A draft of a resume or site that is not saved is kept in the tab's own storage under the
// person's id, so that a reload or a sign-in that ran out does not lose typed text. Only a draft
// that has something to lose is stored; undo steps are not. Storage that is full or forbidden is
// ignored: the drafts then live only in memory.
import { MAX_TURNS, putBack, type Chat, type Turn } from '@/lib/chat';
import { fits, hasUnsaved, startDraft, type DraftState, type Shape } from '@/components/page-editor/draft';

const PREFIX = 'vitae.draft.';
// A conversation outlives its draft (a save, a discard), so it has a prefix of its own.
const CHAT_PREFIX = 'vitae.chat.';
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

/** An explicit log out: nobody's drafts or conversations stay. */
export function clearStoredDrafts() {
  const s = store();
  if (!s) return;
  try {
    for (const name of Object.keys(s)) if (name.startsWith(PREFIX) || name.startsWith(CHAT_PREFIX)) s.removeItem(name);
  } catch {
    // forbidden
  }
}

// --- conversations ---------------------------------------------------------------------------

export type Chats = Record<string, Chat>;

const isStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every((t) => typeof t === 'string');

function parseTurn(v: unknown): Turn | null {
  if (!isObject(v)) return null;
  const { id, you, answer, check, removed, changed, undone, saved } = v;
  const renamed = v.renamed === undefined ? [] : v.renamed;
  if (typeof id !== 'string' || typeof you !== 'string' || typeof answer !== 'string') return null;
  if (!isStrings(check) || !isStrings(removed)) return null;
  if (!Array.isArray(renamed) || !renamed.every((r) => isObject(r) && typeof r.from === 'string' && typeof r.to === 'string')) return null;
  if (typeof changed !== 'boolean' || typeof undone !== 'boolean' || typeof saved !== 'boolean') return null;
  const replaced = v.replaced === true;
  // Lists an older page did not know: missing, or not a list of texts, is empty.
  const unmarked = isStrings(v.unmarked) ? v.unmarked : [];
  const notShown = isStrings(v.notShown) ? v.notShown : [];
  return {
    id, you, answer, check, removed, renamed: renamed.map((r) => ({ from: r.from as string, to: r.to as string })), unmarked, notShown, changed, undone, replaced, saved,
  };
}

function parseChat(raw: string | null): Chat | null {
  try {
    const v: unknown = JSON.parse(raw ?? 'null');
    if (!isObject(v) || !Array.isArray(v.turns)) return null;
    const turns = v.turns.map(parseTurn);
    // What does not fit is dropped, the rest stays.
    const kept = turns.filter((t): t is Turn => !!t).slice(-MAX_TURNS);
    const box = typeof v.box === 'string' ? v.box : '';
    const before = isObject(v.before) ? v.before : null;
    // A message that was on its way when the tab was left goes back into the box.
    const asking = typeof v.asking === 'string' && v.asking.trim() ? v.asking : null;
    const chat: Chat = { turns: kept, box: asking ? putBack(box, asking) : box, before, asking: null };
    if (typeof v.revision === 'number' && Number.isInteger(v.revision) && v.revision >= 0) chat.revision = v.revision;
    return chat;
  } catch {
    return null;
  }
}

const hasSomething = (c: Chat) => c.turns.length > 0 || c.box !== '' || c.asking !== null;

/** Another person's conversations are removed here, never shown. */
export function loadChats(personId: string): Chats {
  const s = store();
  if (!s) return {};
  const chats: Chats = {};
  try {
    const mine = `${CHAT_PREFIX}${personId}.`;
    for (const name of Object.keys(s)) {
      if (!name.startsWith(CHAT_PREFIX)) continue;
      if (!name.startsWith(mine)) {
        s.removeItem(name);
        continue;
      }
      const [kind, ...id] = name.slice(mine.length).split('.');
      const chat = kind && id.length ? parseChat(s.getItem(name)) : null;
      if (chat && hasSomething(chat)) chats[draftKey(kind as DraftKind, id.join('.'))] = chat;
      else s.removeItem(name);
    }
  } catch {
    // forbidden
  }
  return chats;
}

/** Makes the storage hold exactly the conversations that have something in them. */
export function storeChats(personId: string, chats: Chats) {
  const s = store();
  if (!s) return;
  try {
    const wanted = new Map<string, string>();
    for (const [key, c] of Object.entries(chats)) {
      if (hasSomething(c)) wanted.set(storedChatName(personId, key), JSON.stringify({ turns: c.turns, box: c.box, before: c.before, asking: c.asking, revision: c.revision }));
    }
    const mine = `${CHAT_PREFIX}${personId}.`;
    for (const name of Object.keys(s)) if (name.startsWith(mine) && !wanted.has(name)) s.removeItem(name);
    for (const [name, text] of wanted) {
      try {
        s.setItem(name, text);
      } catch {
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

function storedChatName(personId: string, key: string): string {
  const [kind, ...id] = key.split(':');
  return `${CHAT_PREFIX}${personId}.${kind}.${id.join(':')}`;
}
