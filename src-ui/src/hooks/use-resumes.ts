import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useMemo } from 'react';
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

// The key starts with its own word, not 'resumes': the list is invalidated after a deletion or a
// generation, and that must not ask for a deleted resume's text. The text is asked for again when
// the page is opened again (an older resume takes its name and contact from the profile). While a
// new PDF is being made it is asked for every 2 seconds, and only then.
export function useResumeContent(id: string, enabled: boolean) {
  return useQuery({
    queryKey: ['resume-content', id],
    queryFn: () => api.getResumeContent(id),
    enabled: !!id && enabled,
    retry: false,
    refetchOnWindowFocus: 'always',
    refetchInterval: (q) => {
      const d = q.state.data;
      return d && d.pdf_revision < d.revision && !d.render_error ? 2000 : false;
    },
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

// What the earlier versions card needs for one resume. Every key carries the resume's id.
export function useResumeVersionTools(id: string) {
  const queryClient = useQueryClient();
  return useMemo(
    () => ({
      scope: ['resume-versions', id] as const,
      loadList: () => api.getResumeVersions(id),
      loadOne: (versionId: string) => api.getResumeVersion(id, versionId),
      show: (content: unknown) => api.viewResume(id, content as ResumeContent),
      putBack: (versionId: string, revision: number) => api.putBackResumeVersion(id, versionId, revision),
      loadStored: () => api.getResumeContent(id),
      // What is stored now (an answer, or a fresh look): the page's own query takes it, so the page shows it.
      async takeStored(data: Awaited<ReturnType<typeof api.getResumeContent>>) {
        await queryClient.cancelQueries({ queryKey: ['resume-content', id] });
        queryClient.setQueryData(['resume-content', id], data);
        void queryClient.invalidateQueries({ queryKey: ['resumes'] });
      },
    }),
    [id, queryClient]
  );
}
