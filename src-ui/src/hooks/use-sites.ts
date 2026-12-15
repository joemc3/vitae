import { useQuery, useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query';
import type {
  PortfolioGenerateRequest,
  SiteResponse,
  TargetedGenerateRequest,
} from '@/types/api';
import * as api from '@/services/api';

export function useSitesPolling() {
  return useQuery({
    queryKey: ['sites'],
    queryFn: () => api.getSites(),
    // Asked again with every answer, failed ones too: the data stays, so the page keeps asking.
    refetchInterval: (query) =>
      query.state.data?.some((s) => s.status === 'queued' || s.status === 'generating')
        ? 3000
        : false,
  });
}

// The server's answer goes into the list at once, so the page follows the site even when the
// next list request fails or hangs. A list answer still on its way is older than this row.
async function showSite(queryClient: QueryClient, site: SiteResponse) {
  await queryClient.cancelQueries({ queryKey: ['sites'] });
  queryClient.setQueryData<SiteResponse[]>(['sites'], (old) =>
    old?.some((s) => s.id === site.id)
      ? old.map((s) => (s.id === site.id ? site : s))
      : [site, ...(old ?? [])]
  );
  // Not awaited: a slow list must not hold the dialog open.
  void queryClient.invalidateQueries({ queryKey: ['sites'] });
}

export function useGeneratePortfolio() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data: PortfolioGenerateRequest) => api.generatePortfolio(data),
    onSuccess: (site) => showSite(queryClient, site),
  });
}

export function useGenerateTargeted() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data: TargetedGenerateRequest) => api.generateTargeted(data),
    onSuccess: (site) => showSite(queryClient, site),
  });
}

export function useRetrySite() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.retrySite(id),
    onSuccess: (site) => showSite(queryClient, site),
  });
}

export function useDeleteSite() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.deleteSite(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['sites'] });
    },
  });
}
