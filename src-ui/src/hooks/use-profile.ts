import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { profileChanged } from '@/lib/profile-changed';
import * as api from '@/services/api';
import { uploadPhoto, deletePhoto } from '@/services/api';

export function useProfile() {
  return useQuery({
    queryKey: ['profile'],
    queryFn: () => api.getProfile(),
    retry: (failureCount, error) => {
      if ((error as { response?: { status: number } })?.response?.status === 404) {
        return false;
      }
      return failureCount < 3;
    },
  });
}

export function useUploadPhoto() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (file: File) => uploadPhoto(file),
    onSuccess: () => {
      profileChanged(queryClient);
      // A new photo of the same type is stored under the same path, so the key alone would
      // keep showing the old picture.
      void queryClient.invalidateQueries({ queryKey: ['profile-photo'] });
    },
  });
}

export function useDeletePhoto() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => deletePhoto(),
    onSuccess: () => profileChanged(queryClient),
  });
}
