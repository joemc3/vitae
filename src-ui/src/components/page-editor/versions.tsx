import { useEffect, useRef, useState } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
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
import { PageFrame } from '@/components/page-editor/frame';
import { sameContent, type Shape } from '@/components/page-editor/draft';
import { RESUME_SHAPE } from '@/components/page-editor/resume-shape';
import { useResumeVersionTools } from '@/hooks/use-resumes';
import { useSiteVersionTools } from '@/hooks/use-sites';
import { siteShape } from '@/components/page-editor/site-shape';
import type { ResumeContentResponse } from '@/types/resume';
import type { SiteContentResponse } from '@/types/api';

export interface VersionItem {
  id: string;
  reason: string;
  created_at: string;
}

export interface StoredState {
  content: unknown;
  revision: number;
}

export interface EarlierVersionsProps<S extends StoredState = StoredState> {
  /** "resume" or "site": the word used in the sentences. */
  word: string;
  /** Starts every query key and carries the owner's id, so another one's versions never show. */
  scope: readonly unknown[];
  shape: Shape;
  /** What is stored now. Its revision is part of the list's key: a save asks for the list again. */
  stored: S;
  loadList: () => Promise<VersionItem[]>;
  loadOne: (versionId: string) => Promise<{ content: unknown }>;
  /** A content as a page (HTML). Stores nothing. */
  show: (content: unknown) => Promise<{ html: string }>;
  putBack: (versionId: string, revision: number) => Promise<S>;
  /** Called when the server has put a version back, before the page takes it: whatever was said about the old text is out of date. */
  onPutBack?: () => void;
  /** A put back whose answer was lost turned out to be done: what is stored is that version. */
  onFoundDone?: () => void;
  /** What is stored now, asked for afresh. */
  loadStored: () => Promise<S>;
  /** An answer or a fresh look at what is stored: the page takes it. */
  takeStored: (data: S) => Promise<void>;
  /** The draft holds changes that are not saved. */
  unsaved: boolean;
  saving: boolean;
  /** Its file is public: putting a version back publishes it. */
  publish: boolean;
  /** What publishing is called in the button and the sentence under it: a resume's PDF, or a site's page. */
  publishing?: { button: string; note: string };
  /** Another reason why a version cannot be put back now (the page is being published). */
  hold?: string;
  title?: string;
  /** The address of the person's photo: a site's page shows it (a `blob:` address). */
  photo?: string | null;
}

const RESUME_PUBLISH = { button: 'Put back and publish', note: 'Visitors to your portfolio download this PDF.' };

const REASON: Record<string, string> = {
  edit: 'Before changes you saved',
  chat: 'Before changes from the chat',
  put_back: 'Before an earlier version was put back',
  again: 'Before it was made again',
};
const reasonText = (reason: string) => REASON[reason] ?? 'Before a change';

const whenText = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'medium' });
};

// Each version's label, unique in the list: versions kept in the same second are numbered, newest first.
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
const GONE = 'This version is not there any more.';
const NOT_PUT_BACK = 'The version could not be put back. Nothing was changed.';

function reply(err: unknown) {
  const response = (err as { response?: { status?: number; data?: { detail?: unknown } } })?.response;
  return { response, status: response?.status ?? 0, detail: response?.data?.detail };
}

/**
 * What a resume (or a site) was before each change that replaced it, newest first. Look shows a
 * version as a page; Put back keeps what it replaces. What differs between a resume and a site
 * comes in as props.
 */
export function EarlierVersions<S extends StoredState>(p: EarlierVersionsProps<S>) {
  const queryClient = useQueryClient();
  const { word } = p;
  const list = useQuery({
    queryKey: [...p.scope, 'list', p.stored.revision],
    queryFn: p.loadList,
    retry: false,
    placeholderData: keepPreviousData,
  });

  const [open, setOpen] = useState<VersionItem | null>(null);
  const [putting, setPutting] = useState(false);
  const [problem, setProblem] = useState('');
  const [doubt, setDoubt] = useState(false);
  const [done, setDone] = useState(false);
  const confirmation = useRef<HTMLParagraphElement>(null);
  // Radix gives focus back to the button that opened the dialog; after a success it goes to the line.
  const focusConfirmation = useRef(false);

  const look = useQuery({
    queryKey: [...p.scope, 'look', open?.id],
    queryFn: async () => {
      const one = await p.loadOne(open!.id);
      const page = await p.show(one.content);
      return { content: one.content, html: page.html };
    },
    enabled: !!open,
    retry: false,
  });

  useEffect(() => {
    if (done) confirmation.current?.focus();
  }, [done]);

  const same = !!look.data && sameContent(p.shape, look.data.content, p.stored.content);
  // A put back nobody answered, and the stored one now is that version: it was done.
  const alreadyDone = same && doubt;
  useEffect(() => {
    if (alreadyDone) p.onFoundDone?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [alreadyDone]);

  const why = p.unsaved
    ? 'You have changes that are not saved. Save or discard them first.'
    : p.saving
      ? `Putting a version back is off while the ${word} is being saved.`
      : p.hold ?? '';
  const publishing = p.publishing ?? RESUME_PUBLISH;

  const close = () => {
    if (putting) return;
    if (alreadyDone) {
      focusConfirmation.current = true;
      setDone(true);
    }
    setOpen(null);
    setProblem('');
    setDoubt(false);
  };

  const lookAgain = async () => {
    try {
      await p.takeStored(await p.loadStored());
    } catch {
      /* the page's own query asks again by itself */
    }
  };

  const putBack = async () => {
    if (!open || putting) return;
    setPutting(true);
    setProblem('');
    try {
      const data = await p.putBack(open.id, p.stored.revision);
      p.onPutBack?.();
      await p.takeStored(data);
      void queryClient.invalidateQueries({ queryKey: [...p.scope, 'list'] });
      focusConfirmation.current = true;
      setDone(true);
      setOpen(null);
      setDoubt(false);
    } catch (err) {
      const { response, status, detail } = reply(err);
      if (!response || status >= 500) {
        setDoubt(true);
        setProblem(UNKNOWN);
        await lookAgain();
        void queryClient.invalidateQueries({ queryKey: [...p.scope, 'list'] });
      } else if (status === 404) {
        setProblem(GONE);
        void queryClient.invalidateQueries({ queryKey: [...p.scope, 'list'] });
      } else {
        setProblem(typeof detail === 'string' && detail ? detail : NOT_PUT_BACK);
        // Another revision is stored by now, or the PDF is being made: look again for the next try.
        if (status === 409) await lookAgain();
      }
    } finally {
      setPutting(false);
    }
  };

  if (list.isError && !list.data) {
    return (
      <p role="alert" className="text-sm text-muted-foreground">
        The earlier versions of this {word} could not be loaded.
      </p>
    );
  }
  const versions = list.data ?? [];
  if (versions.length === 0 && !done) return null;

  const goneNow = problem === GONE;

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base">{p.title ?? 'Earlier versions'}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-sm text-muted-foreground">
          This {word} as it was before each change you saved. Putting one back keeps the one it replaces.
        </p>
        {done && (
          <p ref={confirmation} tabIndex={-1} role="status" className="text-sm outline-none">
            That version was put back. The one before it is kept in this list.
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
                aria-label={`Look at the version of ${label}`}
                onClick={() => {
                  setDone(false);
                  setProblem('');
                  setDoubt(false);
                  setOpen(v);
                }}
              >
                Look
              </Button>
            </li>
          ))}
        </ul>
      </CardContent>

      <Dialog open={!!open} onOpenChange={(o) => !o && close()}>
        <DialogContent
          className="flex max-h-[90dvh] w-[calc(100vw-1rem)] max-w-3xl flex-col gap-0 overflow-hidden p-0"
          onCloseAutoFocus={(e) => {
            if (!focusConfirmation.current) return;
            focusConfirmation.current = false;
            e.preventDefault();
            confirmation.current?.focus();
          }}
        >
          <DialogHeader className="p-4 pb-2 sm:p-6 sm:pb-2">
            <DialogTitle>An earlier version</DialogTitle>
            <DialogDescription>
              {open ? `This ${word} as it was before the change of ${whenText(open.created_at)}.` : ''}
            </DialogDescription>
          </DialogHeader>

          {/* The page above scrolls; the foot with the buttons stays in view. */}
          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-2 sm:px-6">
          {look.isLoading && <p className="text-sm text-muted-foreground">Loading this version...</p>}
          {look.isError && (
            <Alert variant="destructive">
              <AlertDescription>This version could not be loaded.</AlertDescription>
            </Alert>
          )}
          {look.data && (
            <div className="w-full overflow-hidden border bg-white shadow-sm">
              <PageFrame html={look.data.html} drawnFor={look.data.content} title="Earlier version" photo={p.photo} />
            </div>
          )}

          </div>

          {/* What speaks about the buttons stands beside them, not under the whole page. */}
          <div className="space-y-2 border-t px-4 pt-3 empty:hidden sm:px-6">
          {alreadyDone && <p className="text-sm">That version was put back. It is the {word} now.</p>}
          {same && !alreadyDone && (
            <p className="text-sm">This version is the same as the {word} now. Nothing would change.</p>
          )}
          {problem && !alreadyDone && (
            <Alert variant="destructive">
              <AlertDescription>{problem}</AlertDescription>
            </Alert>
          )}
          {why && <p className="text-sm text-muted-foreground">{why}</p>}
          {p.publish && !alreadyDone && !why && <p className="text-sm text-muted-foreground">{publishing.note}</p>}
          {!alreadyDone && !why && (
            <p className="text-sm text-muted-foreground">
              The {word} as it is now is kept first, so this can be undone.
            </p>
          )}

          </div>

          <DialogFooter className="gap-2 p-4 pt-3 sm:gap-2 sm:space-x-0 sm:px-6">
            <Button variant="outline" onClick={close} disabled={putting}>
              Close
            </Button>
            {!alreadyDone && (
              <Button onClick={putBack} disabled={putting || !look.data || same || !!why || goneNow}>
                {p.publish ? publishing.button : 'Put back'}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}

/** The earlier versions of one resume: the card with a resume's own functions. */
export function ResumeVersions(props: {
  id: string;
  stored: ResumeContentResponse;
  unsaved: boolean;
  saving: boolean;
  onPutBack?: () => void;
}) {
  const tools = useResumeVersionTools(props.id);
  return (
    <EarlierVersions
      word="resume"
      shape={RESUME_SHAPE}
      scope={tools.scope}
      stored={props.stored}
      loadList={tools.loadList}
      loadOne={tools.loadOne}
      show={tools.show}
      putBack={tools.putBack}
      onPutBack={props.onPutBack}
      loadStored={tools.loadStored}
      takeStored={tools.takeStored}
      unsaved={props.unsaved}
      saving={props.saving}
      publish={props.stored.public === true}
    />
  );
}

/** The earlier versions of one site: the same card; putting a version back publishes the page. */
export function SiteVersions(props: {
  id: string;
  stored: SiteContentResponse;
  unsaved: boolean;
  saving: boolean;
  /** The page is being published: nothing can be put back until that is done. */
  publishing: boolean;
  photo?: string | null;
  onPutBack?: () => void;
  onFoundDone?: () => void;
}) {
  const tools = useSiteVersionTools(props.id);
  return (
    <EarlierVersions
      word="site"
      shape={siteShape(props.stored.printed)}
      scope={tools.scope}
      stored={props.stored}
      loadList={tools.loadList}
      loadOne={tools.loadOne}
      show={tools.show}
      putBack={tools.putBack}
      onPutBack={props.onPutBack}
      onFoundDone={props.onFoundDone}
      loadStored={tools.loadStored}
      takeStored={tools.takeStored}
      unsaved={props.unsaved}
      saving={props.saving}
      publish
      photo={props.photo}
      publishing={{ button: 'Put back and publish', note: 'Visitors see this version once it is published.' }}
      hold={props.publishing ? 'Your last changes are still being published. Put a version back when that is done.' : undefined}
    />
  );
}
