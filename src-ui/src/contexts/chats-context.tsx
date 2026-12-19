import { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react';
import { emptyChat, type Chat, type Step } from '@/lib/chat';
import { loadChats, storeChats, type Chats } from '@/lib/draft-storage';
import { isStoringStopped } from '@/services/api';

interface ChatsValue {
  /** The conversation of a draft key (`resume:<id>`) as of the last render. */
  chat: (key: string) => Chat;
  /** As it is this moment (also between two renders). */
  now: (key: string) => Chat;
  update: (key: string, fn: (c: Chat) => Chat) => void;
  forget: (key: string) => void;
  /** The draft of this key ended (thrown away, or begun anew): what its turns began from is not known any more. */
  forgetSteps: (key: string) => void;
  /** What each changed turn began from and made, by turn id: in memory, so that undo steps can be told. */
  froms: Map<string, Step>;
  /** A message stands unsent in a box, or is on its way. */
  hasUnsent: boolean;
  /** The model chosen for this tab's session (a provider's name); '' when none was chosen. */
  provider: string;
  setProvider: (p: string) => void;
}

const ChatsContext = createContext<ChatsValue | null>(null);

// Above the pages, beside the drafts: a conversation outlives the page, a save and a discard. It
// is in the tab's storage under the person's id, and another person's is removed, never shown.
export function ChatsProvider({ personId, children }: { personId: string; children: React.ReactNode }) {
  const [chats, setChats] = useState<Chats>(() => loadChats(personId));
  const ref = useRef(chats);
  const froms = useRef(new Map<string, Step>()).current;
  const [provider, setProvider] = useState('');

  const commit = useCallback(
    (next: Chats) => {
      ref.current = next;
      setChats(next);
      // Not once the page is leaving (Log out): an answer that comes late must not write it back.
      if (!isStoringStopped()) storeChats(personId, next);
    },
    [personId]
  );

  const now = useCallback((key: string) => ref.current[key] ?? emptyChat, []);
  const update = useCallback(
    (key: string, fn: (c: Chat) => Chat) => {
      const existing = ref.current[key];
      const next = fn(existing ?? emptyChat);
      if (next === (existing ?? emptyChat)) return;
      commit({ ...ref.current, [key]: next });
    },
    [commit]
  );
  const forget = useCallback(
    (key: string) => {
      if (!(key in ref.current)) return;
      const next = { ...ref.current };
      for (const t of next[key].turns) froms.delete(t.id);
      delete next[key];
      commit(next);
    },
    [commit, froms]
  );

  const forgetSteps = useCallback(
    (key: string) => {
      for (const t of ref.current[key]?.turns ?? []) froms.delete(t.id);
    },
    [froms]
  );

  const hasUnsent = useMemo(() => Object.values(chats).some((c) => c.box.trim() !== '' || c.asking !== null), [chats]);

  const value = useMemo(
    () => ({ chat: (key: string) => chats[key] ?? emptyChat, now, update, forget, forgetSteps, froms, hasUnsent, provider, setProvider }),
    [chats, now, update, forget, forgetSteps, froms, hasUnsent, provider]
  );
  return <ChatsContext.Provider value={value}>{children}</ChatsContext.Provider>;
}

export function useChats() {
  const context = useContext(ChatsContext);
  if (!context) throw new Error('useChats must be used within a ChatsProvider');
  return context;
}
