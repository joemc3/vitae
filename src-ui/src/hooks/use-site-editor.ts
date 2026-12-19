import * as api from '@/services/api';
import { usePageEditor, type PageKind } from '@/hooks/use-page-editor';
import { siteContentKey, takeSiteText } from '@/hooks/use-sites';
import { SITE_SHAPE_ALL, siteShape } from '@/components/page-editor/site-shape';
import type { SiteContent, SiteContentResponse } from '@/types/api';

// The one 409 that says somebody else changed the text. The others (being made, being published) are
// shown as they are, and the draft stays.
export const SITE_CONFLICT = 'This site was changed since you opened it. Nothing was saved.';

/** Said when an answer comes after the site was changed or made anew. */
export const SITE_CHANGED_MEANWHILE = 'This site was changed meanwhile, so the answer was not put in. Ask again.';

const SITE: PageKind<SiteContentResponse> = {
  kind: 'site',
  shape: SITE_SHAPE_ALL,
  contentKey: siteContentKey,
  view: (id, content) => api.viewSite(id, content as SiteContent),
  get: (id) => api.getSiteContent(id),
  save: (id, body) => api.saveSiteContent(id, { ...body, content: body.content as SiteContent }),
  isConflict: (detail) => detail === SITE_CONFLICT,
  take: takeSiteText,
  askRow: (queryClient, id) => void queryClient.invalidateQueries({ queryKey: ['sites', id] }),
};

/** The draft of one site's text and everything done with it, in the shape of what its page prints. */
export function useSiteEditor(id: string, server: SiteContentResponse | undefined, theme = '') {
  // A new theme, text or set of printed fields is a new picture, though the text may be equal.
  const viewKey = `${theme}|${server?.revision ?? ''}|${JSON.stringify(server?.printed ?? null)}`;
  return usePageEditor(SITE, id, server, siteShape(server?.printed), viewKey);
}
