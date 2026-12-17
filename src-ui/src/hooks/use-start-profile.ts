import { useMutation, useQueryClient } from '@tanstack/react-query';
import { profileChanged } from '@/lib/profile-changed';
import { startProfile } from '@/services/api';
import type { ProfileResponse } from '@/types/api';

/** Starts a profile with a name. On success the profile is what the page now shows. */
export function useStartProfile() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (name: string) => startProfile(name),
    onSuccess: (profile: ProfileResponse) => {
      queryClient.setQueryData(['profile'], profile);
      profileChanged(queryClient);
    },
    onError: (error) => {
      // 409: another tab or a synthesis made one meanwhile. Show it; never replace it.
      if ((error as { response?: { status?: number } })?.response?.status === 409) {
        void queryClient.invalidateQueries({ queryKey: ['profile'] });
      }
    },
  });
}
