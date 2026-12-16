import { useRef } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import * as api from '@/services/api';
import type { ProfileListSection } from '@/services/api';
import { profileChanged } from '@/lib/profile-changed';

export function useSaveSection<T>(section: ProfileListSection | 'basics') {
  const queryClient = useQueryClient();
  // Whether the reload after the last failed save worked. Read when the failure is worded.
  const reloaded = useRef(false);
  const mutation = useMutation({
    mutationFn: ({ base, value }: { base: T; value: T }) =>
      api.saveProfileSection(section, base, value),
    onSuccess: (profile) => {
      queryClient.setQueryData(['profile'], profile);
      profileChanged(queryClient);
    },
    // Refused (409) or not answered: what the page shows may be old, so it is fetched again.
    // The save stays pending until that has ended, so no action is taken on a list about to change.
    onError: async () => {
      await queryClient.invalidateQueries({ queryKey: ['profile'] });
      // Only fresh data takes this mark away: not a reload that failed, nor one put off
      // because the browser is offline (neither rejects).
      reloaded.current = queryClient.getQueryState(['profile'])?.isInvalidated === false;
    },
  });

  /** What to tell the person about a save that failed, true to whether the reload worked. */
  const failureText = (err: unknown): string => {
    const response = (err as { response?: { status?: number; data?: { detail?: unknown } } })?.response;
    const now = reloaded.current;
    if (!response) {
      return now
        ? 'The change was not confirmed: the server did not answer. The profile was loaded again, so what you see is what is stored.'
        : 'It is not known whether the change was saved. Reload this page when the server answers.';
    }
    const detail = response.data?.detail;
    if (typeof detail !== 'string') return 'The change could not be saved.';
    if (response.status !== 409) return detail;
    return now
      ? `${detail} The profile was loaded again, so what you see is what is stored.`
      : `${detail} Reload this page to see what is stored now.`;
  };

  return Object.assign(mutation, { failureText });
}
