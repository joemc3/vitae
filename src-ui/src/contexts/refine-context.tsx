import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { profileChanged } from '@/lib/profile-changed';
import { acceptRefinement, refineProfile } from '@/services/api';
import type { RefineProposal } from '@/types/api';

export type AcceptProblem = '' | 'conflict' | 'unknown' | 'other';

interface RefineValue {
  /** What was typed in the box (kept when a request fails or a proposal is discarded). */
  instruction: string;
  setInstruction: (text: string) => void;
  /** A request for a proposal is on its way. */
  running: boolean;
  status: string;
  /** Why the last request gave no proposal. The instruction is still in the box. */
  error: string;
  proposal: RefineProposal | null;
  /** The instruction the proposal was made from. */
  asked: string;
  /** Accept is on its way. */
  accepting: boolean;
  acceptError: string;
  acceptProblem: AcceptProblem;
  /** A proposal was accepted and stored; `doubt`: after an answer that did not come. */
  saved: '' | 'saved' | 'doubt';
  ask: (provider: string) => void;
  stop: () => void;
  discard: () => void;
  accept: () => void;
  /** Take the confirmation of an accepted proposal away (it is no longer true). */
  clearSaved: () => void;
}

const RefineContext = createContext<RefineValue | null>(null);

const UNREADABLE = 'The answer could not be read. Nothing was changed.';
const UNKNOWN = 'It is not known whether this was saved. Accepting again is safe.';
const CONFLICT = 'Your profile was changed since this was proposed. Nothing was saved.';
const CONFLICT_AFTER_DOUBT =
  'Your profile was changed since this was proposed. This try saved nothing; the one before it may have been saved. Look at your profile below.';
const NOT_SAVED = 'The proposal could not be saved. Nothing was changed.';

const isObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);

function proposalOf(payload: Record<string, unknown>): RefineProposal | null {
  if (!isObject(payload.base) || !isObject(payload.sections)) return null;
  const note = typeof payload.note === 'string' && payload.note.trim() ? payload.note : null;
  // Kept as received: Accept sends back exactly this base and these sections.
  return { base: payload.base, sections: payload.sections, note };
}

// Above the pages, like the synthesis: asking takes a while, and leaving the Profile page and
// coming back still shows the work, the proposal or why there is none. Held in memory only;
// a reload, a log out or another person's sign-in starts empty (the provider is keyed by person).
export function RefineProvider({ children }: { children: React.ReactNode }) {
  const queryClient = useQueryClient();
  const [instruction, setInstruction] = useState('');
  const [running, setRunning] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [proposal, setProposal] = useState<RefineProposal | null>(null);
  const [asked, setAsked] = useState('');
  const [accepting, setAccepting] = useState(false);
  const [acceptError, setAcceptError] = useState('');
  const [acceptProblem, setAcceptProblem] = useState<AcceptProblem>('');
  const [saved, setSaved] = useState<'' | 'saved' | 'doubt'>('');
  const doubt = useRef(false);

  // Which request may still speak: a stopped or replaced one is silent.
  const run = useRef(0);
  const stopper = useRef<(() => void) | null>(null);
  const acceptingRef = useRef(false);
  const instructionRef = useRef(instruction);
  instructionRef.current = instruction;
  const proposalRef = useRef(proposal);
  proposalRef.current = proposal;

  useEffect(() => () => stopper.current?.(), []);

  const ask = useCallback((provider: string) => {
    const text = instructionRef.current.trim();
    if (!text || acceptingRef.current) return;
    const id = ++run.current;
    stopper.current?.();
    setRunning(true);
    setStatus('Starting...');
    setError('');
    setProposal(null);
    setAcceptError('');
    setAcceptProblem('');
    setSaved('');
    doubt.current = false;
    setAsked(text);

    const end = (message: string) => {
      if (id !== run.current) return;
      setRunning(false);
      setStatus('');
      setError(message);
    };
    try {
      stopper.current = refineProfile(
        { provider, instruction: text },
        (event, payload) => {
          if (id !== run.current) return;
          if (event === 'status') {
            setStatus(String(payload.message ?? ''));
          } else if (event === 'proposal') {
            const next = proposalOf(payload);
            if (!next) return end(UNREADABLE);
            setRunning(false);
            setStatus('');
            setProposal(next);
          } else if (event === 'error') {
            end(typeof payload.message === 'string' && payload.message ? payload.message : 'No proposal could be made. Nothing was changed.');
          }
        },
        end
      );
    } catch {
      // The page is leaving (another person signed in or out); nothing was sent.
      end('The request was not sent. Nothing was changed.');
    }
  }, []);

  const stop = useCallback(() => {
    run.current += 1;
    stopper.current?.();
    stopper.current = null;
    setRunning(false);
    setStatus('');
  }, []);

  const discard = useCallback(() => {
    if (acceptingRef.current) return;
    setProposal(null);
    setAcceptError('');
    setAcceptProblem('');
  }, []);

  const accept = useCallback(() => {
    const current = proposalRef.current;
    if (!current || acceptingRef.current) return;
    acceptingRef.current = true;
    setAccepting(true);
    setAcceptError('');
    setAcceptProblem('');
    acceptRefinement({ base: current.base, sections: current.sections })
      .then((profile) => {
        queryClient.setQueryData(['profile'], profile);
        profileChanged(queryClient);
        setProposal(null);
        setInstruction('');
        setSaved(doubt.current ? 'doubt' : 'saved');
      })
      .catch((err) => {
        const response = (err as { response?: { status?: number; data?: { detail?: unknown } } })?.response;
        const status = response?.status;
        const detail = response?.data?.detail;
        if (!response || (status ?? 0) >= 500) {
          // Whether it was stored is not known: the page looks again.
          doubt.current = true;
          setAcceptProblem('unknown');
          setAcceptError(UNKNOWN);
        } else if (status === 409) {
          setAcceptProblem('conflict');
          setAcceptError(doubt.current ? CONFLICT_AFTER_DOUBT : typeof detail === 'string' ? detail : CONFLICT);
        } else {
          setAcceptProblem('other');
          setAcceptError(typeof detail === 'string' ? detail : NOT_SAVED);
        }
        profileChanged(queryClient);
      })
      .finally(() => {
        acceptingRef.current = false;
        setAccepting(false);
      });
  }, [queryClient]);

  const clearSaved = useCallback(() => setSaved(''), []);

  const value = useMemo(
    () => ({
      instruction,
      setInstruction,
      running,
      status,
      error,
      proposal,
      asked,
      accepting,
      acceptError,
      acceptProblem,
      saved,
      ask,
      stop,
      discard,
      accept,
      clearSaved,
    }),
    [instruction, running, status, error, proposal, asked, accepting, acceptError, acceptProblem, saved, ask, stop, discard, accept, clearSaved]
  );
  return <RefineContext.Provider value={value}>{children}</RefineContext.Provider>;
}

export function useRefine() {
  const context = useContext(RefineContext);
  if (!context) {
    throw new Error('useRefine must be used within a RefineProvider');
  }
  return context;
}
