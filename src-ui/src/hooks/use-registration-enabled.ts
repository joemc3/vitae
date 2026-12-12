import { usePublicConfig } from '@/hooks/use-public-config';

/**
 * Whether this instance accepts new sign-ups, as reported by GET /api/config.
 *
 * Fails closed: while the answer is unknown, or if the request fails, `enabled`
 * is false, so a visitor is never offered an account the API would refuse.
 */
export function useRegistrationEnabled() {
  const query = usePublicConfig();
  return {
    enabled: query.data?.registration_enabled === true,
    isLoading: query.isLoading,
  };
}
