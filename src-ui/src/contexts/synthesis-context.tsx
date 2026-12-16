import { createContext, useCallback, useContext, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { profileChanged } from '@/lib/profile-changed';
import { synthesizeProfile } from '@/services/api';

interface SynthesisValue {
  synthesizing: boolean;
  status: string;
  error: string;
  start: (provider: string) => void;
}

const SynthesisContext = createContext<SynthesisValue | null>(null);

// Above the pages, because making a profile takes minutes: leaving the Profile page and coming
// back still shows it at work, or why it failed, and does not offer to start a second one.
export function SynthesisProvider({ children }: { children: React.ReactNode }) {
  const queryClient = useQueryClient();
  const [synthesizing, setSynthesizing] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');

  const start = useCallback(
    (provider: string) => {
      setSynthesizing(true);
      setStatus('Starting...');
      setError('');

      const end = (message: string) => {
        setSynthesizing(false);
        setStatus('');
        setError(message);
      };
      // The profile may have been changed elsewhere, or stored after all.
      const fail = (message: string) => {
        end(message);
        profileChanged(queryClient);
      };

      synthesizeProfile(
        { provider },
        (event, payload) => {
          if (event === 'status') {
            setStatus((payload as { message: string }).message);
          } else if (event === 'section') {
            setStatus(`Processing ${(payload as { section: string }).section}...`);
          } else if (event === 'complete') {
            end('');
            profileChanged(queryClient);
          } else if (event === 'error') {
            fail((payload as { message?: string }).message || 'Synthesis failed.');
          }
        },
        fail
      );
    },
    [queryClient]
  );

  const value = useMemo(
    () => ({ synthesizing, status, error, start }),
    [synthesizing, status, error, start]
  );
  return <SynthesisContext.Provider value={value}>{children}</SynthesisContext.Provider>;
}

export function useSynthesis() {
  const context = useContext(SynthesisContext);
  if (!context) {
    throw new Error('useSynthesis must be used within a SynthesisProvider');
  }
  return context;
}
