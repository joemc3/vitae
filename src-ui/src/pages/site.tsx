import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import * as api from '@/services/api';
import { Link, useParams } from 'react-router-dom';
import {
  beingMade,
  publishing,
  useSite,
  useSiteContent,
  takeSiteText,
  useMakeSiteAgain,
  useRetrySite,
  useGeneratePortfolio,
} from '@/hooks/use-sites';
import { useProfile } from '@/hooks/use-profile';
import { useProfilePhoto } from '@/hooks/use-profile-photo';
import { useNoModel } from '@/hooks/use-settings';
import { SITE_CHANGED_MEANWHILE, useSiteEditor } from '@/hooks/use-site-editor';
import { useChatModels, usePageChat } from '@/hooks/use-page-chat';
import { useBeside } from '@/hooks/use-beside';
import { useChats } from '@/contexts/chats-context';
import { afterReplaced } from '@/lib/chat';
import { ChatPanel, PLACES } from '@/components/page-editor/chat-panel';
import { useDrafts } from '@/contexts/drafts-context';
import { draftKey } from '@/lib/draft-storage';
import { PageFrame } from '@/components/page-editor/frame';
import { Toolbar } from '@/components/page-editor/toolbar';
import { SaveBar, type SiteStatus } from '@/components/page-editor/save-bar';
import { SiteVersions } from '@/components/page-editor/versions';
import { formatDate } from '@/lib/format-date';
import { NOT_TAILORED, NO_MODEL_FOR_TARGETED, STALE_PORTFOLIO } from '@/lib/site-words';
import { NO_MODEL, idsOf, sameChoice } from '@/lib/document-choice';
import { OfferedResumeLine } from '@/components/offered-resume-line';
import { count } from '@/lib/made-from';
import { DocumentChoice } from '@/components/document-choice';
import { LeftOut, MadeFromLine } from '@/components/made-from';
import { useChoiceCanBeSent, useDropUnusable } from '@/hooks/use-documents';
import type { SiteContent, SiteResponse } from '@/types/api';
import type { ChosenDocument } from '@/types/resume';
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
import { ArrowLeft, ExternalLink, Loader2, MessageSquare, RefreshCw } from 'lucide-react';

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

type Asked = 'again' | 'regenerate' | 'retry' | null;

// The panel stands beside the page from 1440 px of window: under that the page would show its phone layout.
const PLACE = PLACES.wide;
const INTRO = 'Say what should be different. Nothing is stored or public until you press Save and publish.';
const EXAMPLES_PORTFOLIO = ['Make the summary two sentences', 'Leave out the oldest job', 'Shorten the highlights of my latest job'];
const EXAMPLES_TARGETED = ['Make the summary two sentences', 'Put what fits this job best first', 'Leave out the oldest job'];
const NOT_KNOWN_FROM = "It is not known any more what this site's text was made from. The answers know only this text and what you write.";
const WHOLE_PROFILE = 'You last asked for your whole profile, so the answers know all of it, also what this text leaves out.';
/** Milliseconds: how often the row is asked for while an answer is awaited. A test may shorten it. */
export const ROW_WHILE_ASKING_MS = 5000;
const POSTING_GONE = 'The job posting was deleted, so the answers do not know it.';

// What the person cannot type in the page, and where it is changed instead. A targeted site shows no location.
function notTypedHere(targeted: boolean, withModel: boolean): string {
  const untyped = targeted
    ? 'Not typed here: your photo, the titles of the sections and the addresses behind links (LinkedIn, projects, publications).'
    : "Not typed here: your photo, the titles of the sections, a job's location, and the addresses behind links (LinkedIn, projects, publications).";
  const again = targeted ? 'make the site again' : 'regenerate';
  if (!withModel) return `${untyped} Change those in your profile, then ${again}.`;
  return `${untyped} You can ask for another ${targeted ? '' : 'location or '}address under Ask for a change. Change your photo in your profile.`;
}

// What the answers' invented texts are checked against: what they may use besides the site's text.
function checkWordsOf(s: SiteResponse): string {
  const from = s.chat_source ?? (s.documents?.length ? 'documents' : 'profile');
  return from === 'documents' ? 'the documents you chose' : from === 'text' ? "this site's saved text" : 'your profile';
}

const UNSAVED_FIRST = 'You have changes that are not saved. Save or discard them first.';
const KEPT = 'The old text is kept under Earlier versions.';
const STILL_PUBLISHING = 'Your last changes are still being published. Save again when that is done.';

function SiteView({ id }: { id: string }) {
  const site = useSite(id);
  const s = site.data;
  // Being made: the text is about to be replaced, no page. Publishing: the text is stored, the page stays.
  const making = beingMade(s);
  const publishingNow = publishing(s);
  const hasText = !!s?.has_content && !making;
  const content = useSiteContent(id, hasText, s?.revision);
  // Never an old text as the new one: until the text of the row's revision is here there is no editor.
  const stored = content.data && s && content.data.revision >= s.revision ? content.data : undefined;
  const editor = useSiteEditor(id, stored, s?.theme);
  const queryClient = useQueryClient();
  // The text held is newer than the row: the row is asked for, once for each revision.
  const rowBehind = !!content.data && !!s && content.data.revision > s.revision;
  const rowAsked = useRef<number | null>(null);
  useEffect(() => {
    if (!rowBehind || !content.data || rowAsked.current === content.data.revision) return;
    rowAsked.current = content.data.revision;
    void queryClient.invalidateQueries({ queryKey: ['sites', id] });
  }, [rowBehind, content.data, queryClient, id]);
  const [publishingText, setPublishingText] = useState(false);
  const drafts = useDrafts();
  const chats = useChats();
  const key = draftKey('site', id);
  const models = useChatModels();
  const beside = useBeside(PLACE.query);
  // The site is made from the profile (here or in another tab): a question that runs ends, and nothing of it is put in.
  const chat = usePageChat({
    kind: 'site', id, editor, provider: models.provider, beside,
    call: (sid, body, onEvent, onError) => api.refineSite(sid, { ...body, content: body.content as SiteContent }, onEvent, onError),
    changedMeanwhile: SITE_CHANGED_MEANWHILE,
    blocked: making,
  });
  // While an answer is awaited the row is asked for now and then: another tab may press Regenerate, and
  // only a row that is in progress is polled otherwise.
  const rowRef = useRef(site.refetch);
  rowRef.current = site.refetch;
  useEffect(() => {
    if (!editor.asking) return;
    const timer = setInterval(() => void rowRef.current({ cancelRefetch: false }), ROW_WHILE_ASKING_MS);
    return () => clearInterval(timer);
  }, [editor.asking]);
  const panel = useRef<HTMLElement>(null);
  const messageBox = useRef<HTMLTextAreaElement>(null);
  // The cursor does not go back into the page while the person is in the panel.
  editor.focusGuard.current = () => !!panel.current && panel.current.contains(document.activeElement);
  // A site that is gone has no conversation any more.
  const gone = !!site.error && statusOf(site.error) === 404;
  useEffect(() => {
    if (gone) chats.forget(key);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gone]);
  const toolbar = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const [highlight, setHighlight] = useState<{ path: string; danger?: boolean } | null>(null);
  // A version was put back on this visit (a save is `editor.saved`): "Published." is said after either.
  const [putBack, setPutBack] = useState(false);
  const profile = useProfile();
  const photo = useProfilePhoto(profile.data?.id, profile.data?.photo_path ?? null);
  const noModel = useNoModel();
  const again = useMakeSiteAgain();
  const retry = useRetrySite();
  const regenerate = useGeneratePortfolio();
  const [asked, setAsked] = useState<Asked>(null);
  const [checking, setChecking] = useState(false);
  // What the dialog of Regenerate and Make again makes it from: null is the whole profile. Set when it opens.
  const [ids, setIds] = useState<string[] | null>(null);
  const [lastAsked, setLastAsked] = useState<ChosenDocument[] | null>(null);
  const choosing = asked === 'again' || asked === 'regenerate';
  const choiceOk = useChoiceCanBeSent(choosing ? ids : null, noModel);
  const dropUnusable = useDropUnusable();
  const [problem, setProblem] = useState('');
  // What was said about a failed site is over once the site is being made or published.
  const statusBefore = useRef(s?.status);
  useEffect(() => {
    if (statusBefore.current === 'failed' && s?.status !== 'failed') setProblem('');
    statusBefore.current = s?.status;
  }, [s?.status]);

  // Asking again in the background may fail while the page is already there: it stays, unless
  // the site is gone.
  if (site.error && (!s || statusOf(site.error) === 404)) {
    return (
      <div className="space-y-4">
        <BackLink />
        <Problem error={site.error} onTryAgain={() => void site.refetch()} />
        {statusOf(site.error) === 404 && drafts.get(key) && (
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
  const edited = s.edited;
  const unsaved = editor.unsaved;
  const finished = s.status === 'ready' || s.status === 'failed';
  // Once made, its page stays public: while it is made again, and when that fails.
  const canVisit = s.status === 'ready' || !!s.generated_at;
  const textProblem = (stored ? null : content.error) ?? (editor.view ? null : editor.viewError);
  // While an answer is awaited the site cannot be made again, and what the answer was asked about must stay.
  const asking = editor.asking;
  const busy = again.isPending || regenerate.isPending || retry.isPending || checking || asking;
  // What follows a save or a put back of this visit: said in the bar, not on a page that was only opened.
  const visited = editor.saved || putBack;
  const siteStatus: SiteStatus = {
    kind: 'site',
    publishing: publishingNow,
    published: !publishingNow && !rowBehind && visited && s.status === 'ready',
    failed: !publishingNow && visited && s.status === 'failed' ? s.error_message || 'This site could not be published.' : null,
    show: publishingNow || (visited && (s.status === 'failed' || (s.status === 'ready' && !rowBehind))),
  };

  const start = (what: Exclude<Asked, null>, row = s) => {
    setProblem('');
    // The last choice as the row says it now; a retry has no choice of its own.
    setLastAsked(row.documents_asked ?? null);
    setIds(idsOf(row.documents_asked));
    setAsked(what);
  };
  // `row`: the row a run without a dialog was decided on.
  const run = async (what: Exclude<Asked, null>, row = s) => {
    setProblem('');
    const inDialog = asked === what;
    // What the dialog shows is what is sent; without a dialog it is the whole profile.
    const sent = inDialog ? ids : null;
    // The last choice the page knew of: the server refuses when the row has another one by now.
    const seen = inDialog ? idsOf(lastAsked) : idsOf(row.documents_asked);
    try {
      if (what === 'again') await again.mutateAsync({ id: s.id, document_ids: sent, documents_seen: seen });
      else if (what === 'retry') await retry.mutateAsync(s.id);
      else await regenerate.mutateAsync({ theme: s.theme, document_ids: sent, documents_seen: seen });
      setAsked(null);
    } catch (err) {
      const words = sentence(err, 'This could not be done. Nothing was changed.');
      if (statusOf(err) === 409 && what !== 'retry') {
        // This page may be behind: if the row has another choice now, the dialog opens with it or takes it.
        let now: SiteResponse | undefined;
        try {
          now = (await site.refetch()).data;
        } catch {
          // The row could not be read: the sentence stands.
        }
        if (now && !sameChoice(idsOf(now.documents_asked), seen)) {
          start(what, now);
          // Ticks are never turned into the whole profile: only the person does that.
          if (sent && !now.documents_asked) setIds(sent);
        }
        setProblem(words);
      } else {
        setProblem(words);
        if (inDialog && ids) await dropUnusable(setIds);
      }
    }
  };
  // Regenerating a portfolio is asked about when it would replace what the person changed, and always
  // when the last choice was documents: what it is made from is shown before it is sent.
  // Without a dialog nothing shows it, so the row is read again first: another tab may have chosen documents.
  const regenerateNow = async () => {
    if (edited || unsaved || s.documents_asked) return start('regenerate');
    setProblem('');
    setChecking(true);
    const now = await site.refetch();
    setChecking(false);
    if (now.isError || !now.data) setProblem(sentence(now.error, 'This could not be done. Nothing was changed.'));
    else if (now.data.documents_asked || now.data.edited) start('regenerate', now.data);
    else await run('regenerate', now.data);
  };

  // The posting is gone: the server retries such a site from its text, which replaces nothing.
  const postingGone = targeted && !s.job_posting_id;
  // A failed site whose saved text never became public: Retry would write the text anew.
  const savedNotPublic = s.status === 'failed' && s.edited && s.build_from === 'profile';
  const retryReplaces = savedNotPublic && !postingGone;
  // "from your profile" follows the choice: a failed making says which documents it was.
  const fromWhat = s.documents?.length ? `the ${count(s.documents.length)} you chose` : 'your profile';

  // Another text was stored in the page's place: what was said about the old one no longer holds.
  const replaced = () => {
    chats.forgetSteps(key);
    chats.update(key, afterReplaced);
  };
  const showPanel = hasText && !!stored && !textProblem && !!editor.view;
  const standing = [
    ...(s.chat_source === 'text' ? [NOT_KNOWN_FROM] : []),
    ...(targeted && postingGone ? [POSTING_GONE] : []),
    ...(s.chat_source === 'profile' && s.status === 'failed' && s.build_from === 'profile' ? [WHOLE_PROFILE] : []),
  ];

  // Publishes the stored text as it is: what Save sends when nothing was changed.
  const publishText = async () => {
    if (!stored) return;
    setProblem('');
    setPublishingText(true);
    try {
      const answer = await api.saveSiteContent(s.id, { revision: stored.revision, content: stored.content, reason: 'edit' });
      await takeSiteText(queryClient, s.id, answer);
      setPutBack(true);
    } catch (err) {
      const code = statusOf(err);
      setProblem(
        code === undefined || code >= 500
          ? 'The server did not answer, or failed: it is not known whether this is being published. Pressing it again is safe.'
          : sentence(err, 'This could not be published.')
      );
      // It may have been queued all the same, or somebody else did something: the row says so.
      void queryClient.invalidateQueries({ queryKey: ['sites', s.id] });
    } finally {
      setPublishingText(false);
    }
  };

  const retryNow = async () => {
    if (retryReplaces) return start('retry');
    setProblem('');
    try {
      await retry.mutateAsync(s.id);
    } catch (err) {
      setProblem(sentence(err, 'This could not be tried again.'));
    }
  };

  return (
    <div className="space-y-4">
      <div className={PLACE.row}>
        <div className={`min-w-0 space-y-4 ${PLACE.left}`}>
          <BackLink />
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1">
              <h2 className="text-2xl font-bold tracking-tight">{heading}</h2>
              <p className="text-sm text-muted-foreground">
                <span className="capitalize">{s.theme}</span> theme
                {s.generated_at && <> · made {formatDate(s.generated_at)}</>}
                {targeted && s.job_posting_company && <> · {s.job_posting_company}</>}
              </p>
              {s.has_content && !making && (
                <p className="text-sm text-muted-foreground">
                  {targeted
                    ? 'Changes here are on this site only. Its address stays the same.'
                    : 'Changes here are on this site only. Your profile stays as it is.'}
                </p>
              )}
              <MadeFromLine
                documents={s.documents}
                status={s.status}
                buildFrom={s.build_from}
                className="text-sm text-muted-foreground"
              />
              {!making && !(s.status === 'failed' && s.build_from === 'profile') && s.documents && s.documents.length > 0 && (
                <LeftOut entries={s.left_out} noun="site" className="text-sm" />
              )}
              {s.status === 'ready' && s.stale && !targeted && (
                <p className="text-sm text-muted-foreground">{STALE_PORTFOLIO}</p>
              )}
              {s.status === 'ready' && targeted && s.tailored === false && (
                <p className="text-sm text-muted-foreground">{NOT_TAILORED}</p>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {s.status === 'ready' && s.stale && !targeted && s.has_content && (
                <Button variant="outline" disabled={busy} onClick={() => void regenerateNow()}>
                  <RefreshCw className="mr-2 h-4 w-4" />
                  Regenerate
                </Button>
              )}
              {finished && targeted && s.has_content && !postingGone && (
                <Button variant="outline" disabled={busy} onClick={() => start('again')}>
                  <RefreshCw className="mr-2 h-4 w-4" />
                  Make again
                </Button>
              )}
              {showPanel && (
                // Beside the page the panel is there already: this is only a way to it for the keyboard, seen when it has the focus.
                <Button variant="outline" className={PLACE.askButton} onClick={() => messageBox.current?.focus()}>
                  <MessageSquare className="mr-2 h-4 w-4" />
                  Ask for a change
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
              {s.step === 'reading' ? 'Reading your documents.' : 'Making this site.'} This page opens by itself when it is ready.
            </p>
          )}

          {s.status === 'failed' && (
            <div className="space-y-2">
              <Alert variant="destructive">
                <AlertDescription>{s.error_message || 'This site could not be made.'}</AlertDescription>
              </Alert>
              <div className="flex flex-wrap items-center gap-2">
                <Button variant="outline" disabled={retry.isPending || asking} onClick={() => void retryNow()}>
                  {retry.isPending ? (
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  ) : (
                    <RefreshCw className="mr-2 h-4 w-4" />
                  )}
                  Retry
                </Button>
                {retryReplaces && stored && (
                  <Button variant="outline" disabled={unsaved || publishingText || asking} onClick={() => void publishText()}>
                    {publishingText && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                    Publish this text
                  </Button>
                )}
              </div>
              {s.has_content && (
                <p className="text-sm text-muted-foreground">
                  {s.edited && s.build_from === 'content'
                    ? 'Your changes are saved, but visitors do not see them yet. Press Retry to publish them.'
                    : s.edited && postingGone
                      ? 'This is the text as you last saved it. Visitors may still see an older page. Press Retry to publish it.'
                      : s.edited
                        ? `This is the text as you last saved it. Visitors may still see an older page. Publish this text, or press Retry to have it written anew from ${fromWhat}.`
                        : s.build_from === 'content'
                          ? 'Visitors may still see an older page. Press Retry to publish this text, or change it here and publish it.'
                          : postingGone
                            ? 'Visitors still see the last page that was made. This is its text. Press Retry to publish it again, or change the text here and publish it.'
                            : 'Visitors still see the last page that was made. This is its text; if you chose another theme since, it is shown in that one. You can also change the text here and publish it.'}
                </p>
              )}
            </div>
          )}

          {s.status === 'ready' && !s.has_content && (
            <div className="space-y-2">
              <p className="text-sm">
                {postingGone
                  ? 'This site was made before its text was kept, and its job posting has been deleted, so it cannot be opened or made again. Its public page stays as it is.'
                  : targeted
                  ? 'This site was made before its text was kept. Make it again to open it here. Its text will be written anew.'
                  : 'This site was made before its text was kept. Regenerate it once to open it here.'}
              </p>
              {!postingGone && (
                <Button disabled={busy} onClick={() => (targeted ? start('again') : void regenerateNow())}>
                  <RefreshCw className="mr-2 h-4 w-4" />
                  {targeted ? 'Make again' : 'Regenerate'}
                </Button>
              )}
            </div>
          )}

          {hasText &&
            (textProblem ? (
              // Only the text cannot be shown: the line above and Visit stay usable.
              <Problem
                error={textProblem}
                onTryAgain={() => (stored ? editor.ask() : void content.refetch())}
              />
            ) : stored && editor.view ? (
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
                <div className="mx-auto w-full max-w-[1280px] border bg-white shadow-md">
                  <PageFrame
                    html={editor.view.html}
                    drawnFor={editor.view.content}
                    title={heading}
                    photo={photo.url}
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
                <p className="text-xs text-muted-foreground">{notTypedHere(targeted, models.state === 'ready')}</p>
              </>
            ) : (
              <Skeleton className="mx-auto h-96 w-full max-w-[1280px]" />
            ))}

          {hasText && stored && !textProblem && (
            <SaveBar
              rootRef={bar}
              unsaved={editor.unsaved}
              saving={editor.saving}
              canUndo={editor.canUndo}
              canRedo={editor.canRedo}
              asking={editor.asking}
              word="site"
              hasChat
              publish
              saveOff={publishingNow ? STILL_PUBLISHING : undefined}
              conflict={editor.conflict}
              notice={editor.notice}
              problems={editor.problems}
              drawFailed={!!editor.viewError && !!editor.view}
              status={siteStatus}
              onUndo={editor.onUndo}
              onRedo={editor.onRedo}
              onDiscard={editor.discard}
              onSave={() => void editor.save()}
              onSaveInstead={() => void editor.save(true)}
              onLoadStored={() => void editor.loadStored()}
              onTryDraw={() => editor.ask()}
            />
          )}
        </div>
        {showPanel && (
          <aside className={PLACE.aside}>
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
              intro={INTRO}
              standing={standing}
              beside="wide"
              examples={targeted ? EXAMPLES_TARGETED : EXAMPLES_PORTFOLIO}
              checkWords={checkWordsOf(s)}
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

      {hasText && stored && (
        <SiteVersions
          id={s.id}
          stored={stored}
          unsaved={editor.unsaved}
          saving={editor.saving || editor.asking}
          publishing={publishingNow}
          photo={photo.url}
          onPutBack={() => {
            replaced();
            setPutBack(true);
          }}
          onFoundDone={() => {
            replaced();
            setPutBack(true);
          }}
        />
      )}

      <Dialog open={asked !== null} onOpenChange={(open) => !open && !busy && setAsked(null)}>
        <DialogContent className="max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{asked === 'again' ? 'Make this site again?' : asked === 'retry' ? 'Try this site again?' : 'Regenerate this site?'}</DialogTitle>
            <DialogDescription>
              {asked === 'retry'
                ? `Its text is written anew from ${fromWhat}${s.documents?.length ? '' : ' as it is now'}.`
                : choosing && ids !== null
                  ? 'Its text is written anew from the documents you tick, with your name, your contact details and the corrections in your profile.'
                  : 'Its text is written anew from your profile as it is now.'}
              {asked === 'again' &&
                ' The address stays the same, and visitors see the present page until the new one is ready.'}
            </DialogDescription>
          </DialogHeader>
          {choosing && (
            <DocumentChoice
              value={ids}
              onChange={setIds}
              unavailable={noModel ? NO_MODEL : undefined}
              asked={lastAsked}
            />
          )}
          {asked === 'regenerate' && <OfferedResumeLine chosen={ids} />}
          {asked === 'again' && noModel && ids === null && <p className="text-sm">{NO_MODEL_FOR_TARGETED}</p>}
          {unsaved ? (
            <p className="text-sm">{UNSAVED_FIRST}</p>
          ) : edited ? (
            <p className="text-sm">The changes you made on this page are replaced. {KEPT}</p>
          ) : choosing && s.tailored ? (
            <p className="text-sm">{KEPT}</p>
          ) : null}
          {problem && (
            <Alert variant="destructive">
              <AlertDescription>{problem}</AlertDescription>
            </Alert>
          )}
          <DialogFooter>
            <Button variant="outline" disabled={busy} onClick={() => setAsked(null)}>
              Cancel
            </Button>
            <Button disabled={busy || unsaved || (choosing && !choiceOk)} onClick={() => asked && void run(asked)}>
              {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {asked === 'again' ? 'Make again' : asked === 'retry' ? 'Retry' : 'Regenerate'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
