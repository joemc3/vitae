import { useQuery } from '@tanstack/react-query';
import * as api from '@/services/api';

export const USERNAME_KEY = ['username'];

export function useUsername() {
  return useQuery({
    queryKey: USERNAME_KEY,
    queryFn: () => api.getUsername(),
  });
}
