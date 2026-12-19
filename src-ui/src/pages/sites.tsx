import { useEffect, useRef, useState, type ReactElement } from 'react';
import {
  useSitesPolling,
  useGeneratePortfolio,
  useGenerateTargeted,
  useRetrySite,
  useDeleteSite,
} from '@/hooks/use-sites';
import { useJobPostings } from '@/hooks/use-job-postings';
import { useResumes } from '@/hooks/use-resumes';
import { useNoModel } from '@/hooks/use-settings';
import { useChoiceCanBeSent, useDropUnusable } from '@/hooks/use-documents';
import { DocumentChoice } from '@/components/document-choice';
import { NO_MODEL, idsOf, sameChoice, statusOf } from '@/lib/document-choice';
import { count, documentNames, madeFromWords } from '@/lib/made-from';
import { OfferedResumeLine } from '@/components/offered-resume-line';
import { useDrafts } from '@/contexts/drafts-context';
import { draftKey } from '@/lib/draft-storage';
import { ThemeGallery } from '@/components/ThemeGallery';
import { PreviewModal } from '@/components/PreviewModal';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  Globe,
  Plus,
  Trash2,
  ExternalLink,
  RefreshCw,
  Loader2,
  AlertTriangle,
  Eye,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import type { SiteResponse, SiteStatus } from '@/types/api';
import type { ChosenDocument } from '@/types/resume';
import { NOT_TAILORED, NO_MODEL_FOR_TARGETED, STALE_PORTFOLIO } from '@/lib/site-words';

// A site that is only published (its text is stored, `build_from` 'content') is not "being made".
// No default: a status without a badge is a type error.
function statusBadge(site: SiteResponse): ReactElement {
  const status: SiteStatus = site.status;
  if ((status === 'queued' || status === 'generating') && site.build_from !== 'content' && site.step === 'reading') {
    return (
      <Badge variant="secondary">
        <Loader2 className="mr-1 h-3 w-3 animate-spin" />
        Reading your documents
      </Badge>
    );
  }
  if ((status === 'queued' || status === 'generating') && site.build_from === 'content') {
    return (
      <Badge variant="secondary">
        <Loader2 className="mr-1 h-3 w-3 animate-spin" />
        Publishing
      </Badge>
    );
  }
  switch (status) {
    case 'ready':
      return <Badge>Ready</Badge>;
    case 'queued':
      return <Badge variant="secondary">Queued</Badge>;
    case 'generating':
      return (
        <Badge variant="secondary">
          <Loader2 className="mr-1 h-3 w-3 animate-spin" />
          Generating
        </Badge>
      );
    case 'failed':
      return <Badge variant="destructive">Failed</Badge>;
  }
}

function formatDate(iso: string | null): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

function errorText(err: unknown): string {
  const response = (err as { response?: { status?: number; data?: { detail?: string } } })?.response;
  const detail = response?.data?.detail || '';
  // The 409 for an address that is another portfolio's is a sentence of its own, with a link to
  // Settings below; it mentions the username too, so it must not get the text for none set.
  if (response?.status !== 409 && detail.toLowerCase().includes('username')) {
    return 'You need to set a username in Settings before generating sites.';
  }
  return detail || 'Generation failed';
}

// The theme preview does not work yet: its window never shows a page. The buttons come back
// when it does (docs/future-work.md).
const PREVIEW_WORKS: boolean = false;

export { NOT_TAILORED, NO_MODEL_FOR_TARGETED };

// A site being made has no page yet; a finished one without its own text opens to say what to do.
function opens(site: SiteResponse): boolean {
  const making = site.status === 'queued' || site.status === 'generating';
  return (!!site.has_content && !making) || site.status === 'ready';
}

function GenError({ text }: { text: string }) {
  // The dialogs scroll: the sentence comes into view as a whole.
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // In braces: newer browsers return a promise, which React would take for the clean-up.
    ref.current?.scrollIntoView?.({ block: 'nearest' });
  }, [text]);
  return (
    <Alert variant="destructive" ref={ref}>
      <AlertDescription>
        {text}{' '}
        {text.includes('username') && (
          <Link to="/app/settings" className="underline">
            Go to Settings
          </Link>
        )}
      </AlertDescription>
    </Alert>
  );
}

export default function SitesPage() {
  const { data: sites, isLoading, error, refetch: readSites } = useSitesPolling();
  const { data: jobPostings } = useJobPostings();
  // Only for a line in the portfolio dialog: a list that cannot be loaded changes nothing else.
  const { data: resumes } = useResumes();
  const offeredResumeIsOld = resumes?.find((r) => r.newest_general)?.stale === true;
  // Whether a model is set up: only a loaded answer that says none is a reason to warn.
  const noModel = useNoModel();
  const genPortfolio = useGeneratePortfolio();
  const genTargeted = useGenerateTargeted();
  const retryMut = useRetrySite();
  const deleteMut = useDeleteSite();
  const drafts = useDrafts();
  const portfolio = sites?.find((s) => s.type === 'portfolio');
  // Regenerating replaces the text of the page; changes not saved there would be lost, saved ones are kept as a version.
  const portfolioUnsaved = !!portfolio && drafts.isUnsaved(draftKey('site', portfolio.id));

  const [showPortfolioDialog, setShowPortfolioDialog] = useState(false);
  const [showTargetedDialog, setShowTargetedDialog] = useState(false);
  const [selectedTheme, setSelectedTheme] = useState('onyx');
  const [selectedJobId, setSelectedJobId] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<SiteResponse | null>(null);
  const [genError, setGenError] = useState('');
  // null: the whole profile. The portfolio dialog opens with the last choice, the targeted one with none.
  const [portfolioIds, setPortfolioIds] = useState<string[] | null>(null);
  const [portfolioAsked, setPortfolioAsked] = useState<ChosenDocument[] | null>(null);
  const [targetedIds, setTargetedIds] = useState<string[] | null>(null);
  // The person has changed the choice of the open dialog (or pressed its button): it is theirs now.
  const choiceTouched = useRef(false);
  const openPortfolioDialog = () => {
    const show = (row: SiteResponse | undefined) => {
      setPortfolioAsked(row?.documents_asked ?? null);
      setPortfolioIds(idsOf(row?.documents_asked));
    };
    setGenError('');
    choiceTouched.current = false;
    show(portfolio);
    setShowPortfolioDialog(true);
    // The list may be minutes old, and another tab may have chosen since: read again, and followed.
    void readSites().then(({ data }) => {
      if (data && !choiceTouched.current) show(data.find((s) => s.type === 'portfolio'));
    });
  };
  const portfolioOk = useChoiceCanBeSent(portfolioIds, noModel);
  const targetedOk = useChoiceCanBeSent(targetedIds, noModel);
  const dropUnusable = useDropUnusable();
  const [showPreview, setShowPreview] = useState(false);
  const [previewSiteType, setPreviewSiteType] = useState<'portfolio' | 'targeted'>('portfolio');

  const handleGeneratePortfolio = async () => {
    setGenError('');
    choiceTouched.current = true;
    const ids = portfolioIds;
    const seen = idsOf(portfolioAsked);
    try {
      await genPortfolio.mutateAsync({ theme: selectedTheme, document_ids: ids, documents_seen: seen });
      setShowPortfolioDialog(false);
    } catch (err) {
      setGenError(errorText(err));
      if (statusOf(err) === 409) {
        // This page may be behind: if the row has another choice now, the dialog takes it. Ticks are
        // never turned into the whole profile: only the person does that.
        try {
          const { data } = await readSites();
          const row = data?.find((s) => s.type === 'portfolio');
          if (row && !sameChoice(idsOf(row.documents_asked), seen)) {
            setPortfolioAsked(row.documents_asked ?? null);
            if (row.documents_asked || !ids) setPortfolioIds(idsOf(row.documents_asked));
          }
        } catch {
          // The row could not be read: the sentence stands.
        }
      } else if (ids) await dropUnusable(setPortfolioIds);
    }
  };

  const handleGenerateTargeted = async () => {
    setGenError('');
    const ids = targetedIds;
    try {
      await genTargeted.mutateAsync({
        job_posting_id: selectedJobId,
        theme: selectedTheme,
        document_ids: ids,
      });
      setShowTargetedDialog(false);
    } catch (err) {
      setGenError(errorText(err));
      if (ids) await dropUnusable(setTargetedIds);
    }
  };

  // Retrying a failed site whose saved text never became public writes the text anew: asked first.
  // A targeted site whose posting is gone is retried from its text, which replaces nothing.
  const replacesText = (site: SiteResponse) =>
    site.edited && site.build_from === 'profile' && !(site.type === 'targeted' && !site.job_posting_id);
  const [retryAsk, setRetryAsk] = useState<SiteResponse | null>(null);
  const retryUnsaved = !!retryAsk && drafts.isUnsaved(draftKey('site', retryAsk.id));

  const handleRetry = async (site: SiteResponse, confirmed = false) => {
    if (!confirmed && replacesText(site)) {
      setRetryAsk(site);
      return;
    }
    setRetryAsk(null);
    setGenError('');
    try {
      await retryMut.mutateAsync(site.id);
    } catch (err) {
      setGenError(errorText(err));
    }
  };

  const confirmDelete = () => {
    if (deleteTarget) {
      const id = deleteTarget.id;
      // Its draft goes with it, once the site is gone.
      deleteMut.mutate(id, { onSuccess: () => drafts.forget(draftKey('site', id)) });
      setDeleteTarget(null);
    }
  };

  return (
    <TooltipProvider>
      <div className="space-y-6">
        <div className="flex items-center justify-between">
          <h2 className="text-2xl font-bold tracking-tight">Sites</h2>
          <div className="flex gap-2">
            <Button
              variant="outline"
              // Before the list is here nobody knows whether the portfolio was made from chosen documents: the
              // dialog would open with the whole profile.
              disabled={!sites}
              onClick={openPortfolioDialog}
            >
              <RefreshCw className="mr-2 h-4 w-4" />
              {portfolio ? 'Regenerate Portfolio' : 'Generate Portfolio'}
            </Button>
            <Button
              onClick={() => {
                setGenError('');
                setTargetedIds(null);
                setShowTargetedDialog(true);
              }}
            >
              <Plus className="mr-2 h-4 w-4" />
              Generate Targeted
            </Button>
          </div>
        </div>

        {/* Behind a dialog it is not seen: the dialog shows it itself. */}
        {genError && !showPortfolioDialog && !showTargetedDialog && <GenError text={genError} />}

        {error && (
          <Alert variant="destructive">
            <AlertDescription>Failed to load sites.</AlertDescription>
          </Alert>
        )}

        {isLoading && (
          <div className="space-y-3">
            <Skeleton className="h-12 w-full" />
            <Skeleton className="h-12 w-full" />
          </div>
        )}

        {sites && sites.length === 0 && (
          <Card>
            <CardContent className="flex flex-col items-center py-12 text-center">
              <Globe className="mb-3 h-10 w-10 text-muted-foreground" />
              <h3 className="mb-1 text-lg font-medium">No sites generated yet</h3>
              <p className="mb-2 text-sm text-muted-foreground">
                Generate a <strong>portfolio site</strong> for your public presence, or a{' '}
                <strong>targeted site</strong> tailored to a specific job posting.
              </p>
              <p className="text-sm text-muted-foreground">
                Start with your portfolio — it uses your full profile, or only documents you choose.
              </p>
            </CardContent>
          </Card>
        )}

        {sites && sites.length > 0 && (
          <Card>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Type</TableHead>
                  <TableHead>Theme</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Generated</TableHead>
                  <TableHead>URL</TableHead>
                  <TableHead className="w-32" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {sites.map((site) => (
                  <TableRow key={site.id}>
                    <TableCell>
                      <div className="flex items-center gap-2">
                        <Badge variant={site.type === 'portfolio' ? 'default' : 'secondary'}>
                          {site.type}
                        </Badge>
                        {site.stale && site.type === 'portfolio' && (
                          <Tooltip>
                            <TooltipTrigger aria-label="Profile updated since last generation">
                              <AlertTriangle className="h-4 w-4 text-yellow-500" />
                            </TooltipTrigger>
                            <TooltipContent>
                              {STALE_PORTFOLIO}
                            </TooltipContent>
                          </Tooltip>
                        )}
                      </div>
                      {site.type === 'targeted' && site.job_posting_title && (
                        <p className="mt-1 max-w-[14rem] break-words text-xs text-muted-foreground">
                          {site.job_posting_title}
                        </p>
                      )}
                      {madeFromWords(site.documents, site.status, site.build_from) && (
                        <p
                          className="mt-1 max-w-[14rem] break-words text-xs text-muted-foreground"
                          title={documentNames(site.documents ?? [])}
                        >
                          {madeFromWords(site.documents, site.status, site.build_from)}
                        </p>
                      )}
                    </TableCell>
                    <TableCell>{site.theme}</TableCell>
                    <TableCell>
                      {statusBadge(site)}
                      {site.status === 'failed' && site.error_message && (
                        <p className="mt-1 max-w-xs break-words text-xs text-destructive">
                          {site.error_message}
                        </p>
                      )}
                      {site.status === 'ready' && site.type === 'targeted' && site.tailored === false && (
                        <p className="mt-1 max-w-xs break-words text-xs text-muted-foreground">
                          {NOT_TAILORED}
                        </p>
                      )}
                    </TableCell>
                    <TableCell>{formatDate(site.generated_at)}</TableCell>
                    <TableCell>
                      {site.status === 'ready' && site.public_url ? (
                        <a
                          href={site.public_url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-sm text-primary hover:underline"
                        >
                          Visit <ExternalLink className="h-3 w-3" />
                        </a>
                      ) : (
                        <span className="text-sm text-muted-foreground">—</span>
                      )}
                    </TableCell>
                    <TableCell>
                      <div className="flex justify-end gap-1">
                        {opens(site) && (
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <Button variant="ghost" size="icon" asChild>
                                <Link to={`/app/sites/${site.id}`} aria-label="Open site">
                                  <Eye className="h-4 w-4" />
                                </Link>
                              </Button>
                            </TooltipTrigger>
                            <TooltipContent>Open</TooltipContent>
                          </Tooltip>
                        )}
                        {site.status === 'failed' && (
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <Button
                                variant="ghost"
                                size="icon"
                                aria-label="Retry generation"
                                disabled={retryMut.isPending}
                                onClick={() => handleRetry(site)}
                              >
                                <RefreshCw className="h-4 w-4" />
                              </Button>
                            </TooltipTrigger>
                            <TooltipContent>Retry generation</TooltipContent>
                          </Tooltip>
                        )}
                        {site.type === 'targeted' && (
                          <Button
                            variant="ghost"
                            size="icon"
                            aria-label="Delete site"
                            onClick={() => setDeleteTarget(site)}
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Card>
        )}

        {/* Generate Portfolio Dialog */}
        <Dialog open={showPortfolioDialog} onOpenChange={setShowPortfolioDialog}>
          <DialogContent className="max-w-3xl max-h-[80vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>
                {portfolio ? 'Regenerate Portfolio Site' : 'Generate Portfolio Site'}
              </DialogTitle>
              <DialogDescription>Choose a theme, and what it is made from.</DialogDescription>
            </DialogHeader>
            {offeredResumeIsOld && (
              <p className="text-sm text-muted-foreground">
                Your general resume was made before your last profile change. The portfolio offers it
                to visitors until you make a new one under{' '}
                <Link to="/app/resumes" className="underline">
                  Resumes
                </Link>
                .
              </p>
            )}
            {portfolioUnsaved ? (
              <p className="text-sm">
                You have changes that are not saved. Save or discard them first.{' '}
                <Link to={`/app/sites/${portfolio!.id}`} className="underline" onClick={() => setShowPortfolioDialog(false)}>
                  Go to the portfolio&apos;s page
                </Link>
              </p>
            ) : (
              (portfolio?.edited ? (
                <p className="text-sm">
                  The changes you made on this page are replaced. The old text is kept under Earlier versions.
                </p>
              ) : portfolio?.tailored ? (
                <p className="text-sm">The old text is kept under Earlier versions.</p>
              ) : null)
            )}
            <DocumentChoice
              value={portfolioIds}
              onChange={(ids) => {
                choiceTouched.current = true;
                setPortfolioIds(ids);
              }}
              unavailable={noModel ? NO_MODEL : undefined}
              asked={portfolioAsked}
            />
            <OfferedResumeLine chosen={portfolioIds} />
            <ThemeGallery selected={selectedTheme} onSelect={setSelectedTheme} variant="portfolio" />
            {/* Beside the button: the dialog scrolls, and a refusal at its top would not be seen. */}
            {genError && <GenError text={genError} />}
            <DialogFooter>
              {PREVIEW_WORKS && (
                <Button
                  variant="outline"
                  onClick={() => {
                    setPreviewSiteType('portfolio');
                    setShowPreview(true);
                  }}
                >
                  <Eye className="mr-2 h-4 w-4" /> Preview
                </Button>
              )}
              <Button onClick={handleGeneratePortfolio} disabled={genPortfolio.isPending || portfolioUnsaved || !portfolioOk}>
                {genPortfolio.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                {portfolio ? 'Regenerate' : 'Generate'}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* Generate Targeted Dialog */}
        <Dialog open={showTargetedDialog} onOpenChange={setShowTargetedDialog}>
          <DialogContent className="max-w-3xl max-h-[80vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>Generate Targeted Site</DialogTitle>
              <DialogDescription>
                Create a site tailored to a specific job posting.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-4">
              <div className="space-y-2">
                <label className="text-sm font-medium">Job Posting</label>
                <Select value={selectedJobId} onValueChange={setSelectedJobId}>
                  <SelectTrigger>
                    <SelectValue placeholder="Select a job posting" />
                  </SelectTrigger>
                  <SelectContent>
                    {jobPostings?.map((jp) => (
                      <SelectItem key={jp.id} value={jp.id}>
                        {jp.title} — {jp.company}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {(!jobPostings || jobPostings.length === 0) && (
                  <p className="text-sm text-muted-foreground">
                    No job postings yet.{' '}
                    <Link to="/app/job-postings/new" className="text-primary hover:underline">
                      Add one first
                    </Link>
                    .
                  </p>
                )}
              </div>
              {noModel && targetedIds === null && (
                <Alert>
                  <AlertDescription>
                    {NO_MODEL_FOR_TARGETED}{' '}
                    <Link to="/app/settings" className="underline">
                      Go to Settings
                    </Link>
                  </AlertDescription>
                </Alert>
              )}
              <DocumentChoice
                value={targetedIds}
                onChange={setTargetedIds}
                unavailable={noModel ? NO_MODEL : undefined}
              />
              <ThemeGallery selected={selectedTheme} onSelect={setSelectedTheme} variant="targeted" />
            </div>
            {genError && <GenError text={genError} />}
            <DialogFooter>
              {PREVIEW_WORKS && (
                <Button
                  variant="outline"
                  onClick={() => {
                    setPreviewSiteType('targeted');
                    setShowPreview(true);
                  }}
                >
                  <Eye className="mr-2 h-4 w-4" /> Preview
                </Button>
              )}
              <Button
                onClick={handleGenerateTargeted}
                disabled={!selectedJobId || genTargeted.isPending || !targetedOk}
              >
                {genTargeted.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                Generate
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* Retry that writes the text anew */}
        <Dialog open={!!retryAsk} onOpenChange={(open) => !open && setRetryAsk(null)}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Try this site again?</DialogTitle>
              <DialogDescription>
                {retryAsk?.documents?.length
                  ? `Its text is written anew from the ${count(retryAsk.documents.length)} you chose.`
                  : 'Its text is written anew from your profile as it is now.'}
              </DialogDescription>
            </DialogHeader>
            {retryUnsaved ? (
              <p className="text-sm">
                You have changes that are not saved. Save or discard them first.{' '}
                <Link to={`/app/sites/${retryAsk!.id}`} className="underline" onClick={() => setRetryAsk(null)}>
                  Go to this site&apos;s page
                </Link>
              </p>
            ) : (
              <p className="text-sm">The changes you made on this page are replaced. The old text is kept under Earlier versions.</p>
            )}
            <DialogFooter>
              <Button variant="outline" onClick={() => setRetryAsk(null)}>
                Cancel
              </Button>
              <Button disabled={retryMut.isPending || retryUnsaved} onClick={() => retryAsk && void handleRetry(retryAsk, true)}>
                Retry
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* Delete confirmation */}
        <Dialog open={!!deleteTarget} onOpenChange={() => setDeleteTarget(null)}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Delete targeted site?</DialogTitle>
              <DialogDescription>
                This will permanently remove the site and its generated files.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="outline" onClick={() => setDeleteTarget(null)}>
                Cancel
              </Button>
              <Button variant="destructive" onClick={confirmDelete}>
                Delete
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* Preview Modal */}
        <PreviewModal
          open={showPreview}
          onOpenChange={setShowPreview}
          theme={selectedTheme}
          siteType={previewSiteType}
          jobPostingId={previewSiteType === 'targeted' ? selectedJobId : undefined}
          onGenerate={() => {
            if (previewSiteType === 'portfolio') {
              handleGeneratePortfolio();
            } else {
              handleGenerateTargeted();
            }
          }}
        />
      </div>
    </TooltipProvider>
  );
}
