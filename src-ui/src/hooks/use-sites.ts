import { useQuery, useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query';
import type {
  PortfolioGenerateRequest,
  SiteContentResponse,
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
  // The site's own page follows too, with no request of its own.
  queryClient.setQueryData<SiteResponse>(['sites', site.id], site);
  queryClient.setQueryData<SiteResponse[]>(['sites'], (old) =>
    old?.some((s) => s.id === site.id)
      ? old.map((s) => (s.id === site.id ? site : s))
      : [site, ...(old ?? [])]
  );
  // Not awaited: a slow list must not hold the dialog open.
  void queryClient.invalidateQueries({ queryKey: ['sites'] });
}

const IN_PROGRESS = ['queued', 'generating'];

// A site being made is asked again every 3 seconds, as the list does. Its key is under 'sites':
// the list's own key is the list alone, and a new answer for it never replaces this one.
export function useSite(id: string) {
  return useQuery({
    queryKey: ['sites', id],
    queryFn: () => api.getSite(id),
    enabled: !!id,
    retry: false,
    refetchInterval: (q) => (q.state.data && IN_PROGRESS.includes(q.state.data.status) ? 3000 : false),
  });
}

// The text and the page drawn from it have keys of their own words, so that the list's
// invalidation never asks for a deleted site's text, and they carry the times of the site's
// last build: a site made again gets a new key, and the text from before is never shown as the
// new one. `enabled` is for a site that is neither being made nor without text.
export function useSiteContent(id: string, built: string, enabled: boolean) {
  return useQuery({
    queryKey: ['site-content', id, built],
    queryFn: () => api.getSiteContent(id),
    enabled: !!id && enabled,
    retry: false,
  });
}

export function useSiteView(id: string, built: string, content: SiteContentResponse | undefined) {
  return useQuery({
    queryKey: ['site-view', id, built, content?.revision],
    queryFn: () => api.viewSite(id, content!.content),
    enabled: !!id && !!content,
    retry: false,
    // The page is a function of the text; asking again would only redraw the same.
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  });
}

export function useMakeSiteAgain() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.makeSiteAgain(id),
    onSuccess: async (site) => {
      queryClient.removeQueries({ queryKey: ['site-content', site.id] });
      queryClient.removeQueries({ queryKey: ['site-view', site.id] });
      await showSite(queryClient, site);
    },
  });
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
