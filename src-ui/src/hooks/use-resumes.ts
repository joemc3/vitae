import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import type { GeneralResumeRequest, ResumeContent, TargetedResumeRequest } from '@/types/resume';
import * as api from '@/services/api';

export function useResumes() {
  return useQuery({
    queryKey: ['resumes'],
    queryFn: () => api.getResumes(),
  });
}

export function useResumesPolling() {
  const query = useResumes();
  const hasActiveJobs = query.data?.some(
    (r) => r.status === 'queued' || r.status === 'tailoring' || r.status === 'rendering'
  );

  return useQuery({
    queryKey: ['resumes'],
    queryFn: () => api.getResumes(),
    refetchInterval: hasActiveJobs ? 3000 : false,
  });
}

const IN_PROGRESS = ['queued', 'tailoring', 'rendering'];

// A resume being made is asked again every 3 seconds, as the list does.
export function useResume(id: string) {
  return useQuery({
    queryKey: ['resumes', id],
    queryFn: () => api.getResume(id),
    enabled: !!id,
    retry: false,
    refetchInterval: (q) => (q.state.data && IN_PROGRESS.includes(q.state.data.status) ? 3000 : false),
  });
}

// The next two keys start with their own word, not 'resumes': the list is invalidated after a
// deletion or a generation, and that must not draw an unchanged page again or ask for a deleted
// resume's text. The text is asked for again when the page is opened again (an older resume takes
// its name and contact from the profile); the same text gives the same view, without a redraw.
export function useResumeContent(id: string, enabled: boolean) {
  return useQuery({
    queryKey: ['resume-content', id],
    queryFn: () => api.getResumeContent(id),
    enabled: !!id && enabled,
    retry: false,
    refetchOnWindowFocus: false,
  });
}

// Keyed by id and content; the last html of the same resume stays while a new one is on its way. Not asked again on
// window focus: the frame would be drawn again for nothing.
export function useResumeView(id: string, content: ResumeContent | undefined) {
  return useQuery({
    queryKey: ['resume-view', id, content],
    queryFn: () => api.viewResume(id, content!),
    enabled: !!id && !!content,
    retry: false,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    placeholderData: (before, query) => (query?.queryKey[1] === id ? before : undefined),
  });
}

export function useGenerateGeneralResume() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data: GeneralResumeRequest) => api.generateGeneralResume(data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['resumes'] });
    },
  });
}

export function useGenerateTargetedResume() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data: TargetedResumeRequest) => api.generateTargetedResume(data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['resumes'] });
    },
  });
}

export function useDeleteResume() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.deleteResume(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['resumes'] });
    },
  });
}
