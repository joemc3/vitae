import { useCallback } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import * as api from '@/services/api';
import type { ProfileResponse } from '@/types/api';
import { profileChanged } from '@/lib/profile-changed';

export type SaveResult =
  | { kind: 'ok'; profile: ProfileResponse }
  /** 422: something typed is refused; nothing written. */
  | { kind: 'invalid'; detail: unknown }
  /** 409: the section was changed somewhere else; nothing written. */
  | { kind: 'conflict'; detail: string }
  /** No answer, or a server error (a proxy's 502 or 504 too): whether it was saved is not known. */
  | { kind: 'unknown' }
  /** Any other refusal. */
  | { kind: 'other'; message: string };

const RELOAD_MS = 10_000;

const CONFLICT = 'This section was changed somewhere else since you opened it. Nothing was saved.';

/** One way to save any section, and to look at what is stored afterwards. Never waits long. */
export function useSaveSection() {
  const queryClient = useQueryClient();

  const save = useCallback(
    async (section: api.ProfileListSection | 'basics', base: unknown, value: unknown): Promise<SaveResult> => {
      try {
        const profile = await api.saveProfileSection(section, base, value);
        queryClient.setQueryData(['profile'], profile);
        profileChanged(queryClient);
        return { kind: 'ok', profile };
      } catch (err) {
        const response = (err as { response?: { status?: number; data?: { detail?: unknown } } })?.response;
        const status = response?.status;
        const detail = response?.data?.detail;
        if (!response || (status ?? 0) >= 500) return { kind: 'unknown' };
        if (status === 422) return { kind: 'invalid', detail };
        if (status === 409) return { kind: 'conflict', detail: typeof detail === 'string' ? detail : CONFLICT };
        return { kind: 'other', message: typeof detail === 'string' ? detail : 'The change could not be saved.' };
      }
    },
    [queryClient]
  );

  /** The stored profile, or null when it could not be loaded in about 10 s. Puts it on the page. */
  const reload = useCallback(async (): Promise<ProfileResponse | null> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const profile = await Promise.race([
        api.getProfile(),
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), RELOAD_MS);
        }),
      ]);
      if (profile) queryClient.setQueryData(['profile'], profile);
      return profile;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }, [queryClient]);

  return { save, reload };
}
