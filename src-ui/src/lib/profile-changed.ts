import type { QueryClient } from '@tanstack/react-query';

// A profile change makes resumes stale and can change what a site would show: whatever lists
// depend on it are asked again when shown.
export function profileChanged(queryClient: QueryClient) {
  void queryClient.invalidateQueries({ queryKey: ['profile'] });
  void queryClient.invalidateQueries({ queryKey: ['sites'] });
  void queryClient.invalidateQueries({ queryKey: ['resumes'] });
  // A change to the profile (a synthesis, an accepted proposal) keeps the one before it.
  void queryClient.invalidateQueries({ queryKey: ['profile-versions'] });
}
