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
import { getProfileVersion, getProfileVersions, putBackVersion } from '@/services/api';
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
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
};

const UNKNOWN = 'It is not known whether this was put back. Putting it back again is safe.';
const NOT_PUT_BACK = 'The version could not be put back. Nothing was changed.';

// The profile as it was before each change the app made to it, newest first. Putting one back
// shows first what would change, and keeps the profile it replaces.
export function EarlierVersions({ current }: { current: ProfileData }) {
  const queryClient = useQueryClient();
  const { hasOpen } = useProfileForms();
  const { synthesizing } = useSynthesis();
  const { accepting } = useRefine();
  const list = useQuery({ queryKey: ['profile-versions'], queryFn: getProfileVersions, retry: false });

  const [open, setOpen] = useState<ProfileVersion | null>(null);
  const [putting, setPutting] = useState(false);
  const [problem, setProblem] = useState('');
  const [doubt, setDoubt] = useState(false);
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
  };

  const putBack = async () => {
    if (!open || putting) return;
    setPutting(true);
    setProblem('');
    try {
      const profile = await putBackVersion(open.id);
      queryClient.setQueryData(['profile'], profile);
      profileChanged(queryClient);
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
          {versions.map((v) => (
            <li key={v.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
              <div className="text-sm">
                <p className="font-medium">{whenText(v.created_at)}</p>
                <p className="text-muted-foreground">{reasonText(v.reason)}</p>
              </div>
              <Button
                variant="outline"
                size="sm"
                disabled={!!why}
                aria-describedby={why ? 'put-back-why' : undefined}
                aria-label={`Put back the version of ${whenText(v.created_at)}`}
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
          {why && <p className="text-sm text-muted-foreground">{why}</p>}

          <DialogFooter>
            <Button variant="outline" onClick={close} disabled={putting}>
              {alreadyDone ? 'Close' : 'Cancel'}
            </Button>
            {!alreadyDone && (
              <Button onClick={putBack} disabled={putting || !!why || !diff || nothing}>
                Put this version back
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
