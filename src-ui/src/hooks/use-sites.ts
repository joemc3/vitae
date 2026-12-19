import { useEffect, useMemo, useRef } from 'react';
import { useQuery, useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query';
import type {
  PortfolioGenerateRequest,
  SiteContent,
  SiteContentResponse,
  SiteSavedResponse,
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
export async function showSite(queryClient: QueryClient, site: SiteResponse) {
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

// Being made: a build from the profile is under way and the text is about to be replaced. Publishing is
// the same states with `build_from` 'content': the text is stored and the page stays open.
export const beingMade = (s: SiteResponse | undefined): boolean =>
  !!s && IN_PROGRESS.includes(s.status) && s.build_from !== 'content';
export const publishing = (s: SiteResponse | undefined): boolean =>
  !!s && IN_PROGRESS.includes(s.status) && s.build_from === 'content';

export const siteContentKey = (id: string) => ['site-content', id] as const;

// The text has one key per site (the row's `updated_at` changes with each step of a publish). It is asked
// for again when the row says its text is newer than the one held and the site is not being made:
// `rowRevision`. `enabled` is for a site that is neither being made nor without text.
export function useSiteContent(id: string, enabled: boolean, rowRevision?: number) {
  const query = useQuery({
    queryKey: siteContentKey(id),
    queryFn: () => api.getSiteContent(id),
    enabled: !!id && enabled,
    retry: false,
    refetchOnWindowFocus: 'always',
  });
  const asked = useRef<number | null>(null);
  const held = query.data?.revision;
  useEffect(() => {
    if (!enabled || rowRevision === undefined || held === undefined || rowRevision <= held) return;
    // Once for each revision the row names: a text that stays behind is not asked for without end.
    if (asked.current === rowRevision || query.isFetching) return;
    asked.current = rowRevision;
    void query.refetch();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, rowRevision, held, query.isFetching]);
  return query;
}

/** What is stored now (an answer of a save, or a fresh look): the page's own query takes it, and the row too. */
export async function takeSiteText(queryClient: QueryClient, id: string, data: SiteContentResponse | SiteSavedResponse) {
  await queryClient.cancelQueries({ queryKey: siteContentKey(id) });
  const { site, ...text } = data as SiteSavedResponse;
  queryClient.setQueryData<SiteContentResponse>(siteContentKey(id), text);
  // No row in the answer (a fresh look, or after a lost answer): the row says what became of the text.
  if (site) await showSite(queryClient, site);
  else void queryClient.invalidateQueries({ queryKey: ['sites'] });
}

export function useSiteVersionTools(id: string) {
  const queryClient = useQueryClient();
  return useMemo(
    () => ({
      scope: ['site-versions', id] as const,
      loadList: () => api.getSiteVersions(id),
      loadOne: (versionId: string) => api.getSiteVersion(id, versionId),
      show: (content: unknown) => api.viewSite(id, content as SiteContent),
      putBack: (versionId: string, revision: number) => api.putBackSiteVersion(id, versionId, revision),
      loadStored: () => {
        void queryClient.invalidateQueries({ queryKey: ['sites', id] });
        return api.getSiteContent(id);
      },
      takeStored: (data: SiteContentResponse) => takeSiteText(queryClient, id, data),
    }),
    [id, queryClient]
  );
}

export function useMakeSiteAgain() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      id,
      document_ids,
      documents_seen,
    }: {
      id: string;
      document_ids: string[] | null;
      documents_seen: string[] | null;
    }) => api.makeSiteAgain(id, document_ids, documents_seen),
    onSuccess: async (site) => {
      queryClient.removeQueries({ queryKey: siteContentKey(site.id) });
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
