import { useQuery, useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query';
import * as api from '@/services/api';
import { uploadEach, type UploadRules } from '@/lib/uploads';
import type { DocumentResponse } from '@/types/api';

export function useDocuments() {
  return useQuery({
    queryKey: ['documents'],
    queryFn: () => api.getDocuments(),
    // Asked again with every answer, failed ones too: the data stays, so the page keeps asking.
    refetchInterval: (query) =>
      query.state.data?.some((d) => d.status === 'processing') ? 3000 : false,
  });
}

export function useDocument(id: string) {
  return useQuery({
    queryKey: ['documents', id],
    queryFn: () => api.getDocument(id),
    enabled: !!id,
  });
}

// What the upload's answer holds goes into the list at once, so the page follows the document
// even when the list request after the batch fails or hangs. A list answer still on its way is
// older than these rows.
async function showDocuments(queryClient: QueryClient, rows: DocumentResponse[]) {
  await queryClient.cancelQueries({ queryKey: ['documents'], exact: true });
  if (!queryClient.getQueryData(['documents'])) {
    // No list yet: the new rows alone would look like the whole of it. Ask anew instead.
    void queryClient.invalidateQueries({ queryKey: ['documents'], exact: true });
    return;
  }
  queryClient.setQueryData<DocumentResponse[]>(['documents'], (old) => {
    let list = old ?? [];
    for (const row of rows) {
      list = list.some((d) => d.id === row.id)
        ? list.map((d) => (d.id === row.id ? row : d))
        : [row, ...list];
    }
    return list;
  });
}

export function useUploadDocuments() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ files, rules }: { files: File[]; rules: UploadRules }) =>
      uploadEach(files, rules, async (file) => {
        // File by file: a later file's failure must not hold back the rows already made.
        await showDocuments(queryClient, await api.uploadDocuments([file]));
      }),
    onSettled: () => {
      // Not awaited: a slow list must not hold the upload zone busy.
      void queryClient.invalidateQueries({ queryKey: ['documents'], exact: true });
    },
  });
}

export function useDeleteDocument() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      api.deleteDocument(id).catch((err) => {
        // Already deleted, on another tab for one: that is what was asked for.
        if (err?.response?.status !== 404) throw err;
      }),
    // After a failure too: the list then shows what is really there.
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['documents'] });
    },
  });
}
