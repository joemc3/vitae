import { Link, useParams } from 'react-router-dom';
import { useResume, useResumeContent, useResumeView } from '@/hooks/use-resumes';
import { downloadResume } from '@/services/api';
import { PageFrame } from '@/components/page-editor/frame';
import { StaleResumeNote } from '@/components/stale-resume-note';
import { formatDate } from '@/lib/format-date';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { ArrowLeft, Download, Loader2 } from 'lucide-react';

const IN_WORDS: Record<string, string> = {
  queued: 'Waiting to be made.',
  tailoring: 'Writing the text for this resume.',
  rendering: 'Making the PDF.',
};

// The server's own sentence when it gave one, else ours.
function sentence(err: unknown, fallback: string): string {
  const detail = (err as { response?: { data?: { detail?: unknown } } })?.response?.data?.detail;
  return typeof detail === 'string' && detail ? detail : fallback;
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
        <AlertDescription>{sentence(error, 'This resume could not be loaded.')}</AlertDescription>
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
      to="/app/resumes"
      className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
    >
      <ArrowLeft className="h-4 w-4" />
      Resumes
    </Link>
  );
}

export default function ResumePage() {
  const { id = '' } = useParams<{ id: string }>();
  const resume = useResume(id);
  const r = resume.data;
  const content = useResumeContent(id, r?.status === 'ready');
  const view = useResumeView(id, content.data?.content);

  // Asking again in the background may fail while the page is already there: it stays, unless the
  // resume is gone.
  if (resume.error && (!r || statusOf(resume.error) === 404)) {
    return (
      <div className="space-y-4">
        <BackLink />
        <Problem error={resume.error} onTryAgain={() => void resume.refetch()} />
      </div>
    );
  }

  if (!r) {
    return (
      <div className="space-y-4">
        <BackLink />
        <Skeleton className="h-10 w-64" />
        <Skeleton className="h-96 w-full" />
      </div>
    );
  }

  const textProblem = (content.data ? null : content.error) ?? (view.data ? null : view.error);
  const heading =
    r.type === 'general' ? 'General resume' : (r.job_posting_title ?? 'Targeted resume');
  const pages = content.data?.pages ?? r.actual_pages;
  const asked = r.page_target;

  return (
    <div className="space-y-4">
      <BackLink />
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h2 className="text-2xl font-bold tracking-tight">{heading}</h2>
          <p className="text-sm text-muted-foreground">
            <span className="capitalize">{r.theme}</span> theme
            {r.generated_at && <> · made {formatDate(r.generated_at)}</>}
            {r.status === 'ready' && pages != null && (
              <>
                {' · '}
                {pages} {pages === 1 ? 'page' : 'pages'}
                {pages !== asked && <>, you asked for {asked}</>}
              </>
            )}
          </p>
          <StaleResumeNote resume={r} className="text-sm text-muted-foreground" />
        </div>
        {r.status === 'ready' && (
          <Button variant="outline" onClick={() => downloadResume(r.id)}>
            <Download className="mr-2 h-4 w-4" />
            Download PDF
          </Button>
        )}
      </div>

      {r.status === 'failed' && (
        <Alert variant="destructive">
          <AlertDescription>
            {r.error_message || 'This resume could not be made.'}
          </AlertDescription>
        </Alert>
      )}

      {IN_WORDS[r.status] && (
        <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
          {IN_WORDS[r.status]} This page opens by itself when it is ready.
        </p>
      )}

      {r.status === 'ready' &&
        (textProblem ? (
          // Only the text cannot be shown: the PDF is there, with its Download above.
          <Problem
            error={textProblem}
            onTryAgain={() => void (content.data ? view.refetch() : content.refetch())}
          />
        ) : view.data ? (
          <div className="mx-auto w-full max-w-[860px] border bg-white shadow-md">
            <PageFrame html={view.data.html} title={heading} />
          </div>
        ) : (
          <Skeleton className="mx-auto h-96 w-full max-w-[860px]" />
        ))}
    </div>
  );
}
