import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  useSite,
  useSiteContent,
  useSiteView,
  useMakeSiteAgain,
  useRetrySite,
  useGeneratePortfolio,
} from '@/hooks/use-sites';
import { useProfile } from '@/hooks/use-profile';
import { useProfilePhoto } from '@/hooks/use-profile-photo';
import { useNoModel } from '@/hooks/use-settings';
import { PageFrame } from '@/components/page-editor/frame';
import { formatDate } from '@/lib/format-date';
import { NOT_TAILORED, NO_MODEL_FOR_TARGETED, STALE_PORTFOLIO } from '@/lib/site-words';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Alert, AlertDescription } from '@/components/ui/alert';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { ArrowLeft, ExternalLink, Loader2, RefreshCw } from 'lucide-react';

// The server's own sentence when it gave one, else ours.
function sentence(err: unknown, fallback: string): string {
  const detail = (err as { response?: { data?: { detail?: unknown } } })?.response?.data?.detail;
  // A refused text comes with a list of places, each with its sentence. The framework's own list
  // (an address that is none) has a `type` too, and words for programmers.
  const place = Array.isArray(detail) ? (detail[0] as { msg?: unknown; type?: unknown } | undefined) : undefined;
  const first = Array.isArray(detail) ? (place?.type === undefined ? place?.msg : undefined) : detail;
  return typeof first === 'string' && first ? first : fallback;
}

function statusOf(err: unknown): number | undefined {
  return (err as { response?: { status?: number } } | null)?.response?.status;
}

function Problem({ error, onTryAgain }: { error: unknown; onTryAgain: () => void }) {
  // No answer, or a server that is just starting again: worth another try.
  const code = statusOf(error);
  return (
    <>
      <Alert variant="destructive">
        <AlertDescription>{sentence(error, 'This site could not be loaded.')}</AlertDescription>
      </Alert>
      {(code === undefined || code >= 500) && (
        <Button variant="outline" onClick={onTryAgain}>
          Try again
        </Button>
      )}
    </>
  );
}

function BackLink() {
  return (
    <Link
      to="/app/sites"
      className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
    >
      <ArrowLeft className="h-4 w-4" />
      Sites
    </Link>
  );
}

// One site at a time: another one starts the page again.
export default function SitePage() {
  const { id = '' } = useParams<{ id: string }>();
  return <SiteView key={id} id={id} />;
}

type Asked = 'again' | 'regenerate' | null;

function SiteView({ id }: { id: string }) {
  const site = useSite(id);
  const s = site.data;
  const making = s?.status === 'queued' || s?.status === 'generating';
  // The text of the build the row says it has: a new build is a new key.
  const built = s ? `${s.generated_at ?? ''}|${s.updated_at}` : '';
  const hasText = !!s?.has_content && !!s && !making;
  const content = useSiteContent(id, built, hasText);
  const view = useSiteView(id, built, content.data);
  const profile = useProfile();
  const photo = useProfilePhoto(profile.data?.id, profile.data?.photo_path ?? null);
  const noModel = useNoModel();
  const again = useMakeSiteAgain();
  const retry = useRetrySite();
  const regenerate = useGeneratePortfolio();
  const [asked, setAsked] = useState<Asked>(null);
  const [problem, setProblem] = useState('');

  // Asking again in the background may fail while the page is already there: it stays, unless
  // the site is gone.
  if (site.error && (!s || statusOf(site.error) === 404)) {
    return (
      <div className="space-y-4">
        <BackLink />
        <Problem error={site.error} onTryAgain={() => void site.refetch()} />
      </div>
    );
  }

  if (!s) {
    return (
      <div className="space-y-4">
        <BackLink />
        <Skeleton className="h-10 w-64" />
        <Skeleton className="h-96 w-full" />
      </div>
    );
  }

  const targeted = s.type === 'targeted';
  const heading = targeted ? (s.job_posting_title ?? 'Targeted site') : 'Portfolio';
  const edited = content.data?.edited;
  const finished = s.status === 'ready' || s.status === 'failed';
  // Once made, its page stays public: while it is made again, and when that fails.
  const canVisit = s.status === 'ready' || !!s.generated_at;
  const textProblem = (content.data ? null : content.error) ?? (view.data ? null : view.error);
  const busy = again.isPending || regenerate.isPending;

  const start = (what: Exclude<Asked, null>) => {
    setProblem('');
    setAsked(what);
  };
  const run = async (what: Exclude<Asked, null>) => {
    setProblem('');
    try {
      if (what === 'again') await again.mutateAsync(s.id);
      else await regenerate.mutateAsync({ theme: s.theme });
      setAsked(null);
    } catch (err) {
      setProblem(sentence(err, 'This could not be done. Nothing was changed.'));
    }
  };
  // Regenerating a portfolio is asked about only when it would replace what the person changed.
  const regenerateNow = () => (edited === false || !s.has_content ? void run('regenerate') : start('regenerate'));

  const retryNow = async () => {
    setProblem('');
    try {
      await retry.mutateAsync(s.id);
    } catch (err) {
      setProblem(sentence(err, 'This could not be tried again.'));
    }
  };

  return (
    <div className="space-y-4">
      <BackLink />
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h2 className="text-2xl font-bold tracking-tight">{heading}</h2>
          <p className="text-sm text-muted-foreground">
            <span className="capitalize">{s.theme}</span> theme
            {s.generated_at && <> · made {formatDate(s.generated_at)}</>}
            {targeted && s.job_posting_company && <> · {s.job_posting_company}</>}
          </p>
          {s.status === 'ready' && s.stale && !targeted && (
            <p className="text-sm text-muted-foreground">{STALE_PORTFOLIO}</p>
          )}
          {s.status === 'ready' && targeted && s.tailored === false && (
            <p className="text-sm text-muted-foreground">{NOT_TAILORED}</p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {s.status === 'ready' && s.stale && !targeted && s.has_content && (
            <Button variant="outline" disabled={busy} onClick={regenerateNow}>
              <RefreshCw className="mr-2 h-4 w-4" />
              Regenerate
            </Button>
          )}
          {finished && targeted && s.has_content && (
            <Button variant="outline" disabled={busy} onClick={() => start('again')}>
              <RefreshCw className="mr-2 h-4 w-4" />
              Make again
            </Button>
          )}
          {canVisit && s.public_url && (
            <Button variant="outline" asChild>
              <a href={s.public_url} target="_blank" rel="noopener noreferrer">
                Visit <ExternalLink className="ml-1 h-3 w-3" />
              </a>
            </Button>
          )}
        </div>
      </div>

      {problem && asked === null && (
        <Alert variant="destructive">
          <AlertDescription>{problem}</AlertDescription>
        </Alert>
      )}

      {making && (
        <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
          Making this site. This page opens by itself when it is ready.
        </p>
      )}

      {s.status === 'failed' && (
        <div className="space-y-2">
          <Alert variant="destructive">
            <AlertDescription>{s.error_message || 'This site could not be made.'}</AlertDescription>
          </Alert>
          <Button variant="outline" disabled={retry.isPending} onClick={() => void retryNow()}>
            {retry.isPending ? (
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            ) : (
              <RefreshCw className="mr-2 h-4 w-4" />
            )}
            Retry
          </Button>
          {s.has_content && (
            <p className="text-sm text-muted-foreground">Visitors still see the last page that was made. This is its text; if you chose another theme since, it is shown in that one.</p>
          )}
        </div>
      )}

      {s.status === 'ready' && !s.has_content && (
        <div className="space-y-2">
          <p className="text-sm">
            {targeted
              ? 'This site was made before its text was kept. Make it again to open it here. Its text will be written anew.'
              : 'This site was made before its text was kept. Regenerate it once to open it here.'}
          </p>
          <Button disabled={busy} onClick={() => (targeted ? start('again') : regenerateNow())}>
            <RefreshCw className="mr-2 h-4 w-4" />
            {targeted ? 'Make again' : 'Regenerate'}
          </Button>
        </div>
      )}

      {hasText &&
        (textProblem ? (
          // Only the text cannot be shown: the line above and Visit stay usable.
          <Problem
            error={textProblem}
            onTryAgain={() => (content.data ? void view.refetch() : void content.refetch())}
          />
        ) : view.data ? (
          <div className="mx-auto w-full max-w-[1280px] border bg-white shadow-md">
            <PageFrame html={view.data.html} title={heading} photo={photo.url} />
          </div>
        ) : (
          <Skeleton className="mx-auto h-96 w-full max-w-[1280px]" />
        ))}

      <Dialog open={asked !== null} onOpenChange={(open) => !open && !busy && setAsked(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{asked === 'again' ? 'Make this site again?' : 'Regenerate this site?'}</DialogTitle>
            <DialogDescription>
              Its text is written anew from your profile as it is now.
              {asked === 'again' &&
                ' The address stays the same, and visitors see the present page until the new one is ready.'}
            </DialogDescription>
          </DialogHeader>
          {asked === 'again' && noModel && <p className="text-sm">{NO_MODEL_FOR_TARGETED}</p>}
          {edited && <p className="text-sm">The changes you made on this page are replaced.</p>}
          {problem && (
            <Alert variant="destructive">
              <AlertDescription>{problem}</AlertDescription>
            </Alert>
          )}
          <DialogFooter>
            <Button variant="outline" disabled={busy} onClick={() => setAsked(null)}>
              Cancel
            </Button>
            <Button disabled={busy} onClick={() => asked && void run(asked)}>
              {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {asked === 'again' ? 'Make again' : 'Regenerate'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
