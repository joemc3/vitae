import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useResume, useResumeContent } from '@/hooks/use-resumes';
import { useResumeEditor } from '@/hooks/use-resume-editor';
import { useChatModels, useResumeChat } from '@/hooks/use-resume-chat';
import { useChats } from '@/contexts/chats-context';
import { afterReplaced } from '@/lib/chat';
import { ChatPanel } from '@/components/page-editor/chat-panel';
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
import { ArrowLeft, Download, Loader2, MessageSquare } from 'lucide-react';

// What the panel offers to begin with: they go into the box, and are not sent.
const EXAMPLES = ['Make the summary two sentences', 'Leave out the oldest job', 'Fit it on one page'];

// From this width of window the panel stands beside the page, under it otherwise.
const BESIDE = '(min-width: 1280px)';
function useBeside(): boolean {
  const [beside, setBeside] = useState(() => !!window.matchMedia?.(BESIDE).matches);
  useEffect(() => {
    const query = window.matchMedia?.(BESIDE);
    if (!query) return;
    const change = () => setBeside(query.matches);
    query.addEventListener?.('change', change);
    return () => query.removeEventListener?.('change', change);
  }, []);
  return beside;
}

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
  const models = useChatModels();
  const beside = useBeside();
  const chat = useResumeChat(id, editor, models.provider, beside);
  const chats = useChats();
  const panel = useRef<HTMLElement>(null);
  const messageBox = useRef<HTMLTextAreaElement>(null);
  // The cursor does not go back into the page while the person is in the panel.
  editor.focusGuard.current = () => !!panel.current && panel.current.contains(document.activeElement);
  const toolbar = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const [highlight, setHighlight] = useState<{ path: string; danger?: boolean } | null>(null);
  const drafts = useDrafts();
  const key = draftKey('resume', id);

  // A resume that is gone has no conversation any more.
  const gone = !!resume.error && statusOf(resume.error) === 404;
  useEffect(() => {
    if (gone) chats.forget(key);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gone]);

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
  const showPanel = r.status === 'ready' && !!c && !textProblem && !!editor.view;

  return (
    <div className="space-y-4">
      <div className="xl:flex xl:items-start xl:gap-6">
        <div className="min-w-0 space-y-4 xl:flex-1">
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
                {showPanel && (
                  // Beside the page the panel is there already: this is only a way to it for the keyboard, seen when it has the focus.
              <Button variant="outline" className="xl:sr-only xl:focus:not-sr-only" onClick={() => messageBox.current?.focus()}>
                    <MessageSquare className="mr-2 h-4 w-4" />
                    Ask for a change
                  </Button>
                )}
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
                  disabled={editor.locked || editor.holding || editor.saving || editor.asking}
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
                    frozen={editor.asking}
                waiting={editor.bare}
                    tinted={chat.tinted}
                    reveal={chat.reveal}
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
              asking={editor.asking}
              canUndo={editor.canUndo}
              canRedo={editor.canRedo}
              word="resume"
              hasChat
              publish={c.public === true}
              conflict={editor.conflict}
              notice={editor.notice}
              problems={editor.problems}
              drawFailed={!!editor.viewError && !!editor.view}
              status={{ kind: 'pdf', updating, renderError, pages: c.pages, pageTarget: c.page_target, show: editor.saved || updating || !!renderError }}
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
        </div>
        {showPanel && (
          <aside className="mt-4 xl:sticky xl:top-6 xl:mt-0 xl:w-80 xl:shrink-0">
            <ChatPanel
              rootRef={panel}
              boxRef={messageBox}
              turns={chat.turns}
              pending={chat.pending}
              box={chat.box}
              onBox={chat.setBox}
              onSend={chat.send}
              onStop={chat.stop}
              canSend={chat.canSend && !!models.provider}
              whyNot={chat.whyNot}
              error={chat.error}
              examples={EXAMPLES}
              checkWords={r.documents && r.documents.length > 0 ? 'your documents' : 'your profile'}
              models={models}
              onShow={chat.show}
              onUndo={() => {
                chat.undo();
                messageBox.current?.focus();
              }}
              onFocusIn={editor.releaseCursor}
            />
          </aside>
        )}
      </div>

      {r.status === 'ready' && c && (
        <ResumeVersions
          id={r.id}
          stored={c}
          unsaved={editor.unsaved}
          saving={editor.saving || editor.asking}
          onPutBack={() => {
            // A draft or not, what was said about the old text no longer holds.
            chats.forgetSteps(key);
            chats.update(key, afterReplaced);
          }}
        />
      )}
    </div>
  );
}
