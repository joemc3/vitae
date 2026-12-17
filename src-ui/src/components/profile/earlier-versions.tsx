import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Alert, AlertDescription } from '@/components/ui/alert';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { ProfileDiffView } from '@/components/profile/proposal-diff';
import { SECTIONS } from '@/components/profile/section-defs';
import { useProfileForms } from '@/contexts/profile-forms-context';
import { useRefine } from '@/contexts/refine-context';
import { useSynthesis } from '@/contexts/synthesis-context';
import { getProfile, getProfileVersion, getProfileVersions, putBackVersion } from '@/services/api';
import { profileChanged } from '@/lib/profile-changed';
import { diffProfile } from '@/lib/refine-diff';
import type { ProfileData, ProfileVersion } from '@/types/api';

const REASON: Record<string, string> = {
  refine: 'Before a change you accepted',
  synthesize: 'Before Re-synthesize',
  put_back: 'Before an earlier version was put back',
};

const reasonText = (reason: string) => REASON[reason] ?? 'Before a change';

const whenText = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'medium' });
};

// Each version's label, unique in the list: versions kept in the same second are numbered,
// newest first, so they and their Put back buttons can be told apart.
function labelled<T extends { created_at: string }>(versions: T[]) {
  const times = versions.map((v) => whenText(v.created_at));
  const total = new Map<string, number>();
  for (const t of times) total.set(t, (total.get(t) ?? 0) + 1);
  const seen = new Map<string, number>();
  return versions.map((v, i) => {
    const t = times[i];
    const n = total.get(t) ?? 1;
    if (n === 1) return { v, label: t };
    const k = (seen.get(t) ?? 0) + 1;
    seen.set(t, k);
    return { v, label: `${t} (${k} of ${n}, newest first)` };
  });
}

const UNKNOWN = 'It is not known whether this was put back. Putting it back again is safe.';
const NO_PROFILE = 'Your profile could not be loaded just now, so what would change cannot be shown. Close this and try again.';
const NOT_PUT_BACK = 'The version could not be put back. Nothing was changed.';

// The profile as it was before each change the app made to it, newest first. Putting one back
// shows first what would change, and keeps the profile it replaces.
export function EarlierVersions({ current }: { current: ProfileData }) {
  const queryClient = useQueryClient();
  const { hasOpen } = useProfileForms();
  const { synthesizing } = useSynthesis();
  const { accepting, saved, clearSaved } = useRefine();
  const list = useQuery({ queryKey: ['profile-versions'], queryFn: getProfileVersions, retry: false });

  const [open, setOpen] = useState<ProfileVersion | null>(null);
  const [putting, setPutting] = useState(false);
  const [problem, setProblem] = useState('');
  const [doubt, setDoubt] = useState(false);
  // The profile is being loaded again, or could not be: the comparison on the screen may not be the stored profile.
  const [reloading, setReloading] = useState(false);
  const [reloadFailed, setReloadFailed] = useState(false);
  const [done, setDone] = useState<'' | 'put' | 'doubt'>('');
  const confirmation = useRef<HTMLParagraphElement>(null);
  // Radix gives focus back to the button that opened the dialog; after a success it goes to the confirmation.
  const focusConfirmation = useRef(false);

  const detail = useQuery({
    queryKey: ['profile-version', open?.id],
    queryFn: () => getProfileVersion(open!.id),
    enabled: !!open,
    retry: false,
  });

  const diff = useMemo(() => {
    if (!detail.data) return null;
    const sections = Object.fromEntries(
      SECTIONS.map((s) => [s.key, (detail.data.data as Record<string, unknown>)?.[s.key]])
    );
    return diffProfile(current, sections);
  }, [detail.data, current]);

  useEffect(() => {
    if (done) confirmation.current?.focus();
  }, [done]);

  // A proposal accepted after a put back: "That version was put back" is no longer the last thing done.
  useEffect(() => {
    if (saved) setDone('');
  }, [saved]);

  // Look at the stored profile again, so that the comparison in the open dialog is the true one.
  const reload = async () => {
    setReloading(true);
    setReloadFailed(false);
    try {
      // Asked directly: a refetch that is already retrying after a failure would be joined, and slow.
      queryClient.setQueryData(['profile'], await getProfile());
    } catch {
      setReloadFailed(true);
    } finally {
      setReloading(false);
    }
  };

  const why = synthesizing
    ? 'Putting a version back is off while a new profile is being made.'
    : hasOpen
      ? 'Putting a version back is off while a form is open. Save or cancel it first.'
      : accepting
        ? 'Putting a version back is off while a proposal is being saved.'
        : '';

  const close = () => {
    if (putting) return;
    setOpen(null);
    setProblem('');
    setDoubt(false);
    setReloadFailed(false);
  };

  const putBack = async () => {
    if (!open || putting) return;
    setPutting(true);
    setProblem('');
    try {
      // What the dialog compared with: the server puts the version back only if that is still stored.
      const profile = await putBackVersion(open.id, current);
      queryClient.setQueryData(['profile'], profile);
      profileChanged(queryClient);
      clearSaved();
      focusConfirmation.current = true;
      setDone(doubt ? 'doubt' : 'put');
      setOpen(null);
      setDoubt(false);
    } catch (err) {
      const response = (err as { response?: { status?: number; data?: { detail?: unknown } } })?.response;
      const detailText = response?.data?.detail;
      if (!response || (response.status ?? 0) >= 500) {
        setDoubt(true);
        setProblem(UNKNOWN);
        profileChanged(queryClient);
      } else {
        setProblem(typeof detailText === 'string' ? detailText : NOT_PUT_BACK);
        // The profile is another one by now (409), or the version is gone after an answer that was
        // lost (404): look again, so that the comparison shown is the true one.
        if (response.status === 409 || (response.status === 404 && doubt)) await reload();
      }
    } finally {
      setPutting(false);
    }
  };

  if (list.isError) {
    return (
      <p role="alert" className="text-sm text-muted-foreground">
        The earlier versions of your profile could not be loaded.
      </p>
    );
  }
  const versions = list.data ?? [];
  if (versions.length === 0 && !done) return null;

  const nothing = diff !== null && diff.sections.length === 0;
  // A put back nobody answered, and the profile now is that version: it was done.
  const alreadyDone = nothing && doubt;

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base">Earlier versions</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-sm text-muted-foreground">
          Your profile as it was before a change the app made to it. Putting one back keeps the profile it replaces.
        </p>
        {done && (
          <p ref={confirmation} tabIndex={-1} role="status" className="text-sm outline-none">
            {done === 'doubt'
              ? 'That version is now your profile.'
              : 'That version was put back. The profile before it is kept in this list.'}
          </p>
        )}
        {why && (
          <p id="put-back-why" className="text-sm text-muted-foreground">
            {why}
          </p>
        )}
        <ul className="divide-y rounded-md border">
          {labelled(versions).map(({ v, label }) => (
            <li key={v.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
              <div className="text-sm">
                <p className="font-medium">{label}</p>
                <p className="text-muted-foreground">{reasonText(v.reason)}</p>
              </div>
              <Button
                variant="outline"
                size="sm"
                disabled={!!why}
                aria-describedby={why ? 'put-back-why' : undefined}
                aria-label={`Put back the version of ${label}`}
                onClick={() => {
                  setDone('');
                  setOpen(v);
                }}
              >
                Put back
              </Button>
            </li>
          ))}
        </ul>
      </CardContent>

      <Dialog open={!!open} onOpenChange={(o) => !o && close()}>
        <DialogContent
          className="max-h-[90vh] max-w-3xl overflow-y-auto"
          onCloseAutoFocus={(e) => {
            if (!focusConfirmation.current) return;
            focusConfirmation.current = false;
            e.preventDefault();
            confirmation.current?.focus();
          }}
        >
          <DialogHeader>
            <DialogTitle>Put back this version?</DialogTitle>
            <DialogDescription>
              {open ? `Your profile as it is now is on the left, the version of ${whenText(open.created_at)} on the right.` : ''}
            </DialogDescription>
          </DialogHeader>

          {detail.isLoading && <p className="text-sm text-muted-foreground">Loading this version...</p>}
          {detail.isError && (
            <Alert variant="destructive">
              <AlertDescription>This version could not be loaded.</AlertDescription>
            </Alert>
          )}
          {diff && !nothing && (
            <>
              <ProfileDiffView diff={diff} other="That version" otherName="that version" />
              <p className="text-sm text-muted-foreground">
                Your profile as it is now is kept first, so this can be undone.
              </p>
            </>
          )}
          {alreadyDone && <p className="text-sm">That version is now your profile.</p>}
          {nothing && !alreadyDone && (
            <p className="text-sm">This version is the same as your profile now. Nothing would change.</p>
          )}
          {problem && !alreadyDone && (
            <Alert variant="destructive">
              <AlertDescription>{problem}</AlertDescription>
            </Alert>
          )}
          {reloading && <p className="text-sm text-muted-foreground">Loading your profile again...</p>}
          {reloadFailed && !reloading && !alreadyDone && (
            <Alert variant="destructive">
              <AlertDescription>{NO_PROFILE}</AlertDescription>
            </Alert>
          )}
          {why && <p className="text-sm text-muted-foreground">{why}</p>}

          <DialogFooter>
            <Button variant="outline" onClick={close} disabled={putting}>
              {alreadyDone ? 'Close' : 'Cancel'}
            </Button>
            {!alreadyDone && (
              <Button onClick={putBack} disabled={putting || reloading || reloadFailed || !!why || !diff || nothing}>
                Put this version back
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
