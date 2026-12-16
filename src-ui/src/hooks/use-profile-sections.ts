import { useMutation, useQueryClient } from '@tanstack/react-query';
import * as api from '@/services/api';
import type { ProfileListSection } from '@/services/api';
import { profileChanged } from '@/lib/profile-changed';

export function useSaveSection<T>(section: ProfileListSection | 'basics') {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ base, value }: { base: T; value: T }) =>
      api.saveProfileSection(section, base, value),
    onSuccess: (profile) => {
      queryClient.setQueryData(['profile'], profile);
      profileChanged(queryClient);
    },
    // Refused (409) or not answered: what the page shows may be old, so it is fetched again.
    onError: () => {
      void queryClient.invalidateQueries({ queryKey: ['profile'] });
    },
  });
}
