import { useQuery } from '@tanstack/react-query';
import * as api from '@/services/api';
import type { UploadRules } from '@/lib/uploads';

/** GET /api/config, shared by every page that needs it (one request, cached). */
export function usePublicConfig() {
  return useQuery({
    queryKey: ['public-config'],
    queryFn: api.getPublicConfig,
    retry: false,
  });
}

/** What the document upload accepts, or undefined until the API has said. */
export function useUploadRules(): UploadRules | undefined {
  const { data } = usePublicConfig();
  if (!data?.upload_extensions || !data.max_upload_size_mb) return undefined;
  return { extensions: data.upload_extensions, maxMb: data.max_upload_size_mb };
}
