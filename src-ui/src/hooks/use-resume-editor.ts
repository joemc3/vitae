import { useCallback } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import * as api from '@/services/api';
import { usePageEditor, type PageKind } from '@/hooks/use-page-editor';
import { RESUME_SHAPE } from '@/components/page-editor/resume-shape';
import type { ResumeContent, ResumeContentResponse } from '@/types/resume';

// What the typing, holding, saving and asking for a new view of a page do is in use-page-editor.ts,
// the same for a resume and for a site; here is what is a resume's own.
export { UNKNOWN, timing, type Applied, type Problem } from '@/hooks/use-page-editor';

export const CHANGED_MEANWHILE = 'This resume was changed meanwhile, so the answer was not put in. Ask again.';
export const UNREADABLE = 'The answer could not be read. Nothing was changed.';

const contentKey = (id: string) => ['resume-content', id] as const;

const RESUME: PageKind<ResumeContentResponse> = {
  kind: 'resume',
  shape: RESUME_SHAPE,
  contentKey,
  view: (id, content) => api.viewResume(id, content as ResumeContent),
  get: (id) => api.getResumeContent(id),
  save: (id, body) => api.saveResumeContent(id, { ...body, content: body.content as ResumeContent }),
  // The only other 409 is "being made".
  isConflict: (detail) => !/being made/i.test(detail),
  async take(queryClient, id, data) {
    await queryClient.cancelQueries({ queryKey: contentKey(id) });
    queryClient.setQueryData(contentKey(id), data);
    void queryClient.invalidateQueries({ queryKey: ['resumes'] });
  },
};

/** The draft of one resume and everything done with it; `renderAgain` makes its PDF again. */
export function useResumeEditor(id: string, server: ResumeContentResponse | undefined) {
  const editor = usePageEditor(RESUME, id, server);
  const queryClient = useQueryClient();
  const { setNotice } = editor;

  const renderAgain = useCallback(async () => {
    try {
      const data = await api.renderResume(id);
      await queryClient.cancelQueries({ queryKey: contentKey(id) });
      queryClient.setQueryData(contentKey(id), data);
      setNotice('');
    } catch (err) {
      const response = (err as { response?: { status?: number; data?: { detail?: unknown } } })?.response;
      const status = response?.status;
      const detail = response?.data?.detail;
      setNotice(typeof detail === 'string' && detail && status !== undefined && status < 500 ? detail : 'The PDF could not be started. Try again.');
    }
  }, [id, queryClient, setNotice]);

  return { ...editor, renderAgain };
}
