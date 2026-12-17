import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { getProfilePhoto } from '@/services/api';

/**
 * The picture as an object URL (a `blob:` address), or null. The photo is fetched with the
 * app's own client, which sends the sign-in header; a token never goes in an address. The key
 * carries the profile's id (one per person) and the photo's path, so a new upload is fetched
 * again and nobody else's picture is ever shown. The URL is let go when it changes or the
 * component does.
 */
export function useProfilePhoto(profileId: string | null | undefined, photoPath: string | null) {
  const enabled = !!profileId && !!photoPath;
  const { data: blob, isError } = useQuery({
    queryKey: ['profile-photo', profileId, photoPath],
    queryFn: () => getProfilePhoto(),
    enabled,
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  });
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!blob) {
      setUrl(null);
      return;
    }
    const made = URL.createObjectURL(blob);
    setUrl(made);
    return () => URL.revokeObjectURL(made);
  }, [blob]);
  return { url: enabled ? url : null, failed: enabled && isError };
}
