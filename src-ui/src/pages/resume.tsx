import { useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useResume, useResumeContent } from '@/hooks/use-resumes';
import { useResumeEditor } from '@/hooks/use-resume-editor';
import { useDrafts } from '@/contexts/drafts-context';
import { draftKey } from '@/lib/draft-storage';
import { ResumeVersions } from '@/components/page-editor/versions';
import { SaveBar } from '@/components/page-editor/save-bar';
import { downloadResume } from '@/services/api';
import { PageFrame } from '@/components/page-editor/frame';
import { Toolbar } from '@/components/page-editor/toolbar';
import { MadeFromLine, LeftOut } from '@/components/made-from';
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

// One resume at a time: another one starts the page again.
export default function ResumePage() {
  const { id = '' } = useParams<{ id: string }>();
  return <ResumeView key={id} id={id} />;
}

function ResumeView({ id }: { id: string }) {
  const resume = useResume(id);
  const r = resume.data;
  const content = useResumeContent(id, r?.status === 'ready');
  const editor = useResumeEditor(id, content.data);
  const toolbar = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const [highlight, setHighlight] = useState<{ path: string; danger?: boolean } | null>(null);
  const drafts = useDrafts();
  const key = draftKey('resume', id);

  // Asking again in the background may fail while the page is already there: it stays, unless the
  // resume is gone.
  if (resume.error && (!r || statusOf(resume.error) === 404)) {
    return (
      <div className="space-y-4">
        <BackLink />
        <Problem error={resume.error} onTryAgain={() => void resume.refetch()} />
        {statusOf(resume.error) === 404 && drafts.get(key) && (
          <div className="space-y-2">
            <p className="text-sm">Your unsaved changes to it cannot be saved any more.</p>
            <Button variant="outline" onClick={() => drafts.forget(key)}>
              Discard them
            </Button>
          </div>
        )}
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

  const textProblem = (content.data ? null : content.error) ?? (editor.view ? null : editor.viewError);
  const heading =
    r.type === 'general' ? 'General resume' : (r.job_posting_title ?? 'Targeted resume');
  const c = content.data;
  const pages = c?.pages ?? r.actual_pages;
  const asked = r.page_target;
  const updating = !!c && c.pdf_revision < c.revision && !c.render_error;
  const renderError = c?.render_error ?? null;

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
          <div className="flex flex-col items-start gap-1 sm:items-end">
            <Button variant="outline" disabled={updating} onClick={() => downloadResume(r.id)}>
              <Download className="mr-2 h-4 w-4" />
              Download PDF
            </Button>
            {editor.unsaved && (
              <p className="text-xs text-muted-foreground">The PDF does not have your unsaved changes.</p>
            )}
            {renderError && !updating && (
              <p className="text-xs text-muted-foreground">This may be the PDF from before your last changes.</p>
            )}
          </div>
        )}
      </div>

      {r.status === 'failed' && (
        <Alert variant="destructive">
          <AlertDescription>
            {r.error_message || 'This resume could not be made.'}
          </AlertDescription>
        </Alert>
      )}

      {r.documents && r.documents.length > 0 && (
        <div className="space-y-2">
          <MadeFromLine
            documents={r.documents}
            status={r.status}
            className="text-sm text-muted-foreground"
          />
          {r.status === 'ready' && <LeftOut entries={r.left_out} className="text-sm" />}
        </div>
      )}

      {IN_WORDS[r.status] && (
        <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
          {r.step === 'reading' && r.status !== 'rendering' ? 'Reading your documents.' : IN_WORDS[r.status]} This page opens by itself when it is ready.
        </p>
      )}

      {r.status === 'ready' &&
        (textProblem ? (
          // Only the text cannot be shown: the PDF is there, with its Download above.
          <Problem
            error={textProblem}
            onTryAgain={() => (content.data ? editor.ask() : void content.refetch())}
          />
        ) : editor.view ? (
          <>
            <Toolbar
              shape={editor.shape}
              content={editor.content}
              where={editor.where}
              groups={editor.groups}
              disabled={editor.locked || editor.holding || editor.saving}
              ops={editor.ops}
              onHighlight={setHighlight}
              onEscape={editor.returnToText}
              onFocusChange={editor.setInStrip}
              rootRef={toolbar}
              holding={editor.holding}
              onHeld={editor.onHeld}
            />
            <div className="mx-auto w-full max-w-[860px] border bg-white shadow-md">
              <PageFrame
                html={editor.view.html}
                drawnFor={editor.view.content}
                title={heading}
                draft={{ content: editor.content, shape: editor.shape }}
                locked={editor.locked}
                onText={editor.onText}
                onEnter={editor.onEnter}
                onLeave={editor.onLeave}
                onUndo={editor.onUndo}
                onRedo={editor.onRedo}
                focusPath={editor.focusPath}
                holding={editor.holding}
                onHeld={editor.onHeld}
                onHeldPress={editor.onHeldPress}
                finishWord={editor.finishWord}
                above={toolbar}
                below={bar}
                onDrawn={editor.onDrawn}
                onSplit={editor.onSplit}
                onRemoveLine={editor.onRemoveLine}
                onMove={editor.onMove}
                onAdd={editor.onAdd}
                getCaret={editor.getCaret}
                highlight={highlight}
                onToolbar={() => toolbar.current?.querySelector<HTMLElement>('button:not(:disabled)')?.focus()}
              />
            </div>
          </>
        ) : (
          <Skeleton className="mx-auto h-96 w-full max-w-[860px]" />
        ))}

      {r.status === 'ready' && c && (
        <SaveBar
          rootRef={bar}
          unsaved={editor.unsaved}
          saving={editor.saving}
          canUndo={editor.canUndo}
          canRedo={editor.canRedo}
          publish={c.public === true}
          conflict={editor.conflict}
          notice={editor.notice}
          problems={editor.problems}
          drawFailed={!!editor.viewError && !!editor.view}
          pdf={{ updating, renderError, pages: c.pages, pageTarget: c.page_target, show: editor.saved || updating || !!renderError }}
          onUndo={editor.onUndo}
          onRedo={editor.onRedo}
          onDiscard={editor.discard}
          onSave={() => void editor.save()}
          onSaveInstead={() => void editor.save(true)}
          onLoadStored={() => void editor.loadStored()}
          onTryDraw={() => editor.ask()}
          onMakePdf={() => void editor.renderAgain()}
        />
      )}

      {r.status === 'ready' && c && (
        <ResumeVersions id={r.id} stored={c} unsaved={editor.unsaved} saving={editor.saving} />
      )}
    </div>
  );
}
