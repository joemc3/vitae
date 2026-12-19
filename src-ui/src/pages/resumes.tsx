import { useState, type Dispatch, type SetStateAction } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  useResumesPolling,
  useGenerateGeneralResume,
  useGenerateTargetedResume,
  useDeleteResume,
} from '@/hooks/use-resumes';
import { useJobPostings } from '@/hooks/use-job-postings';
import { useApiKeyStatuses } from '@/hooks/use-settings';
import { DocumentChoice } from '@/components/document-choice';
import { documentProblem } from '@/lib/document-usable';
import { madeFromWords, documentNames } from '@/lib/made-from';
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
  FileText,
  Plus,
  Trash2,
  Download,
  Eye,
  Loader2,
} from 'lucide-react';
import { downloadResume, getDocuments } from '@/services/api';
import { formatDate } from '@/lib/format-date';
import { StaleResumeNote } from '@/components/stale-resume-note';
import { useDrafts } from '@/contexts/drafts-context';
import { useChats } from '@/contexts/chats-context';
import { draftKey } from '@/lib/draft-storage';
import { Link } from 'react-router-dom';
import type { ResumeResponse } from '@/types/resume';

const THEMES = [
  { value: 'plain', label: 'Plain (B&W)' },
  { value: 'onyx', label: 'Onyx' },
  { value: 'coral', label: 'Coral' },
  { value: 'serene', label: 'Serene' },
  { value: 'jade', label: 'Jade' },
  { value: 'quartz', label: 'Quartz' },
];

const PAGE_OPTIONS = [1, 2, 3, 4];

const NO_MODEL = 'No AI model is set up. Add a key and choose a model in Settings.';

// The server's own sentence; anything else (a list of problems, an object) never reaches the screen.
function refusal(err: unknown): string {
  const detail = (err as { response?: { data?: { detail?: unknown } } })?.response?.data?.detail;
  return typeof detail === 'string' && detail ? detail : 'Generation failed';
}

function statusBadge(status: string, step?: string | null) {
  if (step === 'reading' && ['queued', 'tailoring'].includes(status)) {
    return (
      <Badge variant="secondary">
        <Loader2 className="mr-1 h-3 w-3 animate-spin" />
        Reading your documents
      </Badge>
    );
  }
  switch (status) {
    case 'ready':
      return <Badge>Ready</Badge>;
    case 'queued':
      return <Badge variant="secondary">Queued</Badge>;
    case 'tailoring':
      return (
        <Badge variant="secondary">
          <Loader2 className="mr-1 h-3 w-3 animate-spin" />
          Tailoring
        </Badge>
      );
    case 'rendering':
      return (
        <Badge variant="secondary">
          <Loader2 className="mr-1 h-3 w-3 animate-spin" />
          Rendering
        </Badge>
      );
    case 'failed':
      return <Badge variant="destructive">Failed</Badge>;
    default:
      return <Badge variant="outline">{status}</Badge>;
  }
}

export default function ResumesPage() {
  const { data: resumes, isLoading, error } = useResumesPolling();
  const { data: jobPostings } = useJobPostings();
  const genGeneral = useGenerateGeneralResume();
  const genTargeted = useGenerateTargetedResume();
  const deleteMut = useDeleteResume();
  const drafts = useDrafts();
  const chats = useChats();

  const [showGeneralDialog, setShowGeneralDialog] = useState(false);
  const [showTargetedDialog, setShowTargetedDialog] = useState(false);
  const [selectedTheme, setSelectedTheme] = useState('plain');
  const [selectedPages, setSelectedPages] = useState('2');
  const [selectedJobId, setSelectedJobId] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<ResumeResponse | null>(null);
  const [genError, setGenError] = useState('');
  // null: the whole profile. Each opening of a dialog starts with it.
  const [generalIds, setGeneralIds] = useState<string[] | null>(null);
  const [targetedIds, setTargetedIds] = useState<string[] | null>(null);
  const queryClient = useQueryClient();
  // Only a loaded answer that says none is a reason to grey the choice.
  const { data: apiKeyStatuses } = useApiKeyStatuses();
  const noModel = !!apiKeyStatuses && !apiKeyStatuses.some((x) => x.is_set && x.selected_model);

  // After a refusal the list is read again and what is gone or cannot be used is unticked, so that
  // what stays ticked is what Generate would send.
  // The ticks are those of that moment: the dialog may have been closed and opened again.
  const dropUnusable = async (set: Dispatch<SetStateAction<string[] | null>>) => {
    try {
      const list = await queryClient.fetchQuery({
        queryKey: ['documents'],
        queryFn: () => getDocuments(),
        staleTime: 0,
      });
      const usable = new Set(list.filter((d) => !documentProblem(d)).map((d) => d.id));
      set((now) => now && now.filter((id) => usable.has(id)));
    } catch {
      // The list could not be read: the ticks stay and the sentence stands.
    }
  };

  const handleGenerateGeneral = async () => {
    setGenError('');
    const ids = generalIds;
    try {
      await genGeneral.mutateAsync({
        theme: selectedTheme,
        page_target: parseInt(selectedPages, 10),
        document_ids: ids,
      });
      setShowGeneralDialog(false);
    } catch (err) {
      setGenError(refusal(err));
      if (ids) await dropUnusable(setGeneralIds);
    }
  };

  const handleGenerateTargeted = async () => {
    setGenError('');
    const ids = targetedIds;
    try {
      await genTargeted.mutateAsync({
        job_posting_id: selectedJobId,
        theme: selectedTheme,
        page_target: parseInt(selectedPages, 10),
        document_ids: ids,
      });
      setShowTargetedDialog(false);
    } catch (err) {
      setGenError(refusal(err));
      if (ids) await dropUnusable(setTargetedIds);
    }
  };

  const confirmDelete = () => {
    if (deleteTarget) {
      const id = deleteTarget.id;
      // The draft and the conversation go only when the server has said the resume is deleted.
      deleteMut.mutate(id, { onSuccess: () => {
          drafts.forget(draftKey('resume', id));
          chats.forget(draftKey('resume', id));
        },
      });
      setDeleteTarget(null);
    }
  };

  return (
    <TooltipProvider>
      <div className="space-y-6">
        <div className="flex items-center justify-between">
          <h2 className="text-2xl font-bold tracking-tight">Resumes</h2>
          <div className="flex gap-2">
            <Button
              variant="outline"
              onClick={() => {
                setGenError('');
                setSelectedPages('2');
                setGeneralIds(null);
                setShowGeneralDialog(true);
              }}
            >
              <Plus className="mr-2 h-4 w-4" />
              General Resume
            </Button>
            <Button
              onClick={() => {
                setGenError('');
                setSelectedPages('1');
                setTargetedIds(null);
                setShowTargetedDialog(true);
              }}
            >
              <Plus className="mr-2 h-4 w-4" />
              Targeted Resume
            </Button>
          </div>
        </div>

        {error && (
          <Alert variant="destructive">
            <AlertDescription>Failed to load resumes.</AlertDescription>
          </Alert>
        )}

        {isLoading && (
          <div className="space-y-3">
            <Skeleton className="h-12 w-full" />
            <Skeleton className="h-12 w-full" />
          </div>
        )}

        {resumes && resumes.length === 0 && (
          <Card>
            <CardContent className="flex flex-col items-center py-12 text-center">
              <FileText className="mb-3 h-10 w-10 text-muted-foreground" />
              <h3 className="mb-1 text-lg font-medium">No resumes generated yet</h3>
              <p className="mb-2 text-sm text-muted-foreground">
                Generate a <strong>general resume</strong> from your profile or from documents you
                choose, or a <strong>targeted resume</strong> tailored to a specific job posting.
              </p>
            </CardContent>
          </Card>
        )}

        {resumes && resumes.length > 0 && (
          <Card>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Type</TableHead>
                  <TableHead>Theme</TableHead>
                  <TableHead>Pages</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Generated</TableHead>
                  <TableHead className="w-24" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {resumes.map((resume) => (
                  <TableRow key={resume.id}>
                    <TableCell>
                      <div className="flex items-center gap-2">
                        <Badge variant={resume.type === 'general' ? 'default' : 'secondary'}>
                          {resume.type}
                        </Badge>
                        {resume.job_posting_title && (
                          <span className="text-sm text-muted-foreground">
                            {resume.job_posting_title}
                          </span>
                        )}
                      </div>
                      {resume.status === 'failed' && resume.error_message && (
                        <p className="mt-1 max-w-xs break-words text-xs text-destructive">
                          {resume.error_message}
                        </p>
                      )}
                      {madeFromWords(resume.documents, resume.status) && (
                        <p
                          className="mt-1 max-w-xs break-words text-xs text-muted-foreground"
                          title={documentNames(resume.documents ?? [])}
                        >
                          {madeFromWords(resume.documents, resume.status)}
                        </p>
                      )}
                      <StaleResumeNote
                        resume={resume}
                        className="mt-1 text-xs text-muted-foreground"
                      />
                      {drafts.isUnsaved(draftKey('resume', resume.id)) && (
                        <p className="mt-1 text-xs font-medium">Not saved yet</p>
                      )}
                      {resume.pdf_behind && (
                        <p className="mt-1 text-xs text-muted-foreground">
                          The PDF for your last changes is not finished.
                        </p>
                      )}
                    </TableCell>
                    <TableCell className="capitalize">{resume.theme}</TableCell>
                    <TableCell>
                      {resume.actual_pages ?? resume.page_target}
                      {resume.actual_pages && resume.actual_pages !== resume.page_target && (
                        <span className="text-muted-foreground text-xs ml-1">
                          (target: {resume.page_target})
                        </span>
                      )}
                    </TableCell>
                    <TableCell>{statusBadge(resume.status, resume.step)}</TableCell>
                    <TableCell>{formatDate(resume.generated_at)}</TableCell>
                    <TableCell>
                      <div className="flex justify-end gap-1">
                        {resume.status === 'ready' && (
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <Button variant="ghost" size="icon" asChild>
                                <Link to={`/app/resumes/${resume.id}`} aria-label="Open resume">
                                  <Eye className="h-4 w-4" />
                                </Link>
                              </Button>
                            </TooltipTrigger>
                            <TooltipContent>Open</TooltipContent>
                          </Tooltip>
                        )}
                        {resume.status === 'ready' && (
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <Button
                                variant="ghost"
                                size="icon"
                                aria-label="Download PDF"
                                onClick={() => downloadResume(resume.id)}
                              >
                                <Download className="h-4 w-4" />
                              </Button>
                            </TooltipTrigger>
                            <TooltipContent>Download PDF</TooltipContent>
                          </Tooltip>
                        )}
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label="Delete resume"
                          onClick={() => setDeleteTarget(resume)}
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Card>
        )}

        {/* General Resume Dialog */}
        <Dialog open={showGeneralDialog} onOpenChange={setShowGeneralDialog}>
          <DialogContent className="max-h-[90vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>Generate General Resume</DialogTitle>
              <DialogDescription>
                Create a resume from your profile, or only from documents you choose.
              </DialogDescription>
            </DialogHeader>
            {genError && (
              <Alert variant="destructive">
                <AlertDescription>{genError}</AlertDescription>
              </Alert>
            )}
            <div className="space-y-4">
              <div className="space-y-2">
                <label className="text-sm font-medium">Theme</label>
                <Select value={selectedTheme} onValueChange={setSelectedTheme}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {THEMES.map((t) => (
                      <SelectItem key={t.value} value={t.value}>
                        {t.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <label className="text-sm font-medium">Target Pages</label>
                <Select value={selectedPages} onValueChange={setSelectedPages}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {PAGE_OPTIONS.map((n) => (
                      <SelectItem key={n} value={String(n)}>
                        {n} page{n > 1 ? 's' : ''}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <DocumentChoice
                value={generalIds}
                onChange={setGeneralIds}
                unavailable={noModel ? NO_MODEL : undefined}
              />
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setShowGeneralDialog(false)}>
                Cancel
              </Button>
              <Button onClick={handleGenerateGeneral} disabled={genGeneral.isPending || (generalIds !== null && generalIds.length === 0)}>
                {genGeneral.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                Generate
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* Targeted Resume Dialog */}
        <Dialog open={showTargetedDialog} onOpenChange={setShowTargetedDialog}>
          <DialogContent className="max-h-[90vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>Generate Targeted Resume</DialogTitle>
              <DialogDescription>
                Create a resume tailored to a specific job posting, from your profile or only from documents you choose.
              </DialogDescription>
            </DialogHeader>
            {genError && (
              <Alert variant="destructive">
                <AlertDescription>{genError}</AlertDescription>
              </Alert>
            )}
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
                    No job postings yet. Add one in Job Postings first.
                  </p>
                )}
              </div>
              <div className="space-y-2">
                <label className="text-sm font-medium">Theme</label>
                <Select value={selectedTheme} onValueChange={setSelectedTheme}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {THEMES.map((t) => (
                      <SelectItem key={t.value} value={t.value}>
                        {t.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <label className="text-sm font-medium">Target Pages</label>
                <Select value={selectedPages} onValueChange={setSelectedPages}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {PAGE_OPTIONS.map((n) => (
                      <SelectItem key={n} value={String(n)}>
                        {n} page{n > 1 ? 's' : ''}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <DocumentChoice
                value={targetedIds}
                onChange={setTargetedIds}
                unavailable={noModel ? NO_MODEL : undefined}
              />
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setShowTargetedDialog(false)}>
                Cancel
              </Button>
              <Button
                onClick={handleGenerateTargeted}
                disabled={
                  !selectedJobId ||
                  genTargeted.isPending ||
                  (targetedIds !== null && targetedIds.length === 0)
                }
              >
                {genTargeted.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                Generate
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* Delete Confirmation */}
        <Dialog open={!!deleteTarget} onOpenChange={() => setDeleteTarget(null)}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Delete resume?</DialogTitle>
              <DialogDescription>
                This will permanently remove the resume and its PDF file.
                {deleteTarget?.on_portfolio &&
                  ' Your portfolio offers this PDF: its download link then gives your next newest general resume, or stops working if there is no other.'}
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
      </div>
    </TooltipProvider>
  );
}
