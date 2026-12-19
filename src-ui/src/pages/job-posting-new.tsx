import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  useCreateJobPosting,
  useScrapeJobPosting,
  useParseJobPosting,
} from '@/hooks/use-job-postings';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Loader2, ArrowLeft } from 'lucide-react';
import type { JobPostingCreate } from '@/types/api';
import { errorSentence } from '@/lib/error-sentence';

// draft: the server read a posting; hand: "Fill it in myself"; manual: marks wait for typing.
type Marks = 'draft' | 'hand' | 'manual' | null;
type Field = 'title' | 'company' | 'description';
const FIELDS: Field[] = ['title', 'company', 'description'];
// With or without https://, as the server takes it; never an email address.
const ADDRESS = /^(https?:\/\/)?[^\s/@:]+\.[^\s/@:]+(:\d+)?([/?#]\S*)?$/i;
function asAddress(typed: string): string | null {
  const address = typed.trim();
  if (!ADDRESS.test(address)) return null;
  return /^https?:\/\//i.test(address) ? address : `https://${address}`;
}

// Everything the form stands for, so that it can be put back whole.
interface Filled {
  form: JobPostingCreate;
  marks: Marks;
  edited: Field[];
  source: string | null;
}
const blank = (v: string) => v.trim() === '';

export default function JobPostingNewPage() {
  const navigate = useNavigate();
  const createMut = useCreateJobPosting();
  const scrapeMut = useScrapeJobPosting();
  const parseMut = useParseJobPosting();

  const [url, setUrl] = useState('');
  const [rawText, setRawText] = useState('');
  const [form, setForm] = useState<JobPostingCreate>({
    title: '',
    company: '',
    description: '',
    source_url: null,
    raw_text: null,
    requirements: null,
  });
  const [extracted, setExtracted] = useState(false);
  const [marks, setMarks] = useState<Marks>(null);
  // What the person typed into the form, and what the form was read from ("url:..." or "text:...").
  const [edited, setEdited] = useState<Field[]>([]);
  const [source, setSource] = useState<string | null>(null);
  // The form another posting took the place of.
  const [earlier, setEarlier] = useState<Filled | null>(null);
  // An address that gave nothing: the text pasted next is most likely from there.
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const [focusToken, setFocusToken] = useState(0);
  const [error, setError] = useState('');
  const [saveError, setSaveError] = useState('');
  const [failedFrom, setFailedFrom] = useState<'url' | 'text' | null>(null);
  const formRef = useRef(form);
  formRef.current = form;

  // Once, when a draft arrives: not on later typing.
  useEffect(() => {
    if (!focusToken) return;
    const first = FIELDS.find((f) => blank(formRef.current[f]));
    if (first) document.getElementById(first)?.focus();
  }, [focusToken]);

  const open = (next: JobPostingCreate, how: Marks) => {
    setForm(next);
    setMarks(how);
    setExtracted(true);
    setFocusToken((n) => n + 1);
  };

  const text = (v: unknown) => (typeof v === 'string' ? v : '');

  const setAside = () => {
    if (extracted && FIELDS.some((f) => !blank(form[f]))) setEarlier({ form, marks, edited, source });
  };

  const putBack = () => {
    if (!earlier) return;
    setForm(earlier.form);
    setMarks(earlier.marks);
    setEdited(earlier.edited);
    setSource(earlier.source);
    setExtracted(true);
    setEarlier(null);
    setAside(); // a swap: what stood there can be had back too
    setError('');
    setFailedFrom(null);
  };

  const populateForm = (draft: Partial<JobPostingCreate>, from: string) => {
    const req = draft.requirements;
    // Typed for this posting (by hand before it was read, or read a second time): it stays.
    // A description typed by hand is a posting of its own, not a gap of this one.
    const same = source === from || (source === null && !edited.includes('description'));
    const kept = same ? edited.filter((f) => !blank(form[f])) : [];
    if (!same) setAside();
    const value = (f: Field) => (kept.includes(f) ? form[f] : text(draft[f]));
    setSource(from);
    setEdited(kept);
    open(
      {
        title: value('title'),
        company: value('company'),
        description: value('description'),
        source_url: (source === from && form.source_url) || text(draft.source_url) || null,
        raw_text: text(draft.raw_text) || null,
        requirements: req && typeof req === 'object' && !Array.isArray(req) ? req : null,
      },
      'draft'
    );
  };

  // What is typed over another posting's form would be saved with that one's address and requirements.
  const failed = (from: string) => {
    if (source === null || source === from) return;
    setAside();
    setExtracted(false);
    setMarks(null);
    setEdited([]);
    setSource(null);
  };

  const handleScrape = async () => {
    const from = `url:${url.trim()}`;
    setError('');
    setSaveError('');
    setFailedFrom(null);
    try {
      populateForm(await scrapeMut.mutateAsync({ url }), from);
      setFailedUrl(null);
    } catch (err) {
      failed(from);
      setFailedUrl(asAddress(url));
      setError(errorSentence(err, 'The posting could not be read from that address.'));
      setFailedFrom('url');
    }
  };

  const handleParse = async () => {
    const from = `text:${rawText.trim()}`;
    setError('');
    setSaveError('');
    setFailedFrom(null);
    try {
      const draft = await parseMut.mutateAsync({ raw_text: rawText });
      populateForm({ ...draft, source_url: draft.source_url || failedUrl }, from);
      setFailedUrl(null);
    } catch (err) {
      failed(from);
      setError(errorSentence(err, 'The text could not be read.'));
      setFailedFrom('text');
    }
  };

  const fillMyself = (from: 'url' | 'text' | 'manual') => {
    const next: JobPostingCreate = {
      title: '',
      company: '',
      description: from === 'text' || (from === 'manual' && rawText.trim()) ? rawText : '',
      source_url: from === 'url' ? asAddress(url) : failedUrl,
      raw_text: from !== 'url' && rawText.trim() ? rawText : null,
      requirements: null,
    };
    setError('');
    setSaveError('');
    setFailedFrom(null);
    setEdited([]);
    setSource(from === 'manual' ? null : from === 'url' ? `url:${url.trim()}` : `text:${rawText.trim()}`);
    if (from === 'manual') {
      setForm(next);
      setMarks('manual');
      setExtracted(true);
    } else {
      open(next, 'hand');
    }
  };

  const edit = (field: Field, value: string) => {
    if (!edited.includes(field)) setEdited([...edited, field]);
    setForm({ ...form, [field]: value });
  };

  const handleSave = async () => {
    setError('');
    setSaveError('');
    setFailedFrom(null);
    try {
      await createMut.mutateAsync({
        ...form,
        title: form.title.trim(),
        company: form.company.trim(),
        description: form.description.trim(),
        source_url: form.source_url?.trim() || null,
      });
      navigate('/app/job-postings');
    } catch (err) {
      setSaveError(errorSentence(err, 'The posting could not be saved. Try again.'));
    }
  };

  const showMarks = marks === 'draft' || marks === 'hand' || (marks === 'manual' && edited.length > 0);
  const markSentence =
    marks === 'draft'
      ? 'Not found in the posting. Fill it in to save.'
      : 'Fill this in to save.';
  const empty = FIELDS.filter((f) => blank(form[f]));
  const marked = (f: Field) => showMarks && blank(form[f]);
  const fieldProps = (f: Field) => ({
    id: f,
    value: form[f],
    onChange: (e: { target: { value: string } }) => edit(f, e.target.value),
    required: true,
    'aria-invalid': marked(f) ? true : undefined,
    'aria-describedby': marked(f) ? `${f}-missing` : undefined,
    className: marked(f) ? 'border-destructive' : undefined,
  });
  const mark = (f: Field) =>
    marked(f) && (
      <p id={`${f}-missing`} className="text-sm text-destructive">
        {markSentence}
      </p>
    );
  const names: Record<Field, string> = { title: 'the job title', company: 'the company', description: 'the description' };
  const needed = empty.map((f) => names[f]);
  const neededLine =
    showMarks && needed.length
      ? `Still needed to save: ${needed.join(', ').replace(/, ([^,]*)$/, ' and $1')}.`
      : '';
  const wholeText =
    !!form.raw_text && form.description.trim() === form.raw_text.trim();

  const isExtracting = scrapeMut.isPending || parseMut.isPending;

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3">
        <Button variant="ghost" size="icon" onClick={() => navigate('/app/job-postings')}>
          <ArrowLeft className="h-4 w-4" />
        </Button>
        <h2 className="text-2xl font-bold tracking-tight">Add Job Posting</h2>
      </div>

      {error && (
        <Alert variant="destructive">
          <AlertDescription className="space-y-2">
            <p>{error}</p>
            {failedFrom && (!extracted || FIELDS.every((f) => blank(form[f]))) && (
              <Button variant="outline" size="sm" onClick={() => fillMyself(failedFrom)}>
                Fill it in myself
              </Button>
            )}
          </AlertDescription>
        </Alert>
      )}

      <Card>
        <CardContent className="pt-6">
          <Tabs defaultValue="url">
            <TabsList className="mb-4">
              <TabsTrigger value="url">Paste URL</TabsTrigger>
              <TabsTrigger value="text">Paste Text</TabsTrigger>
              <TabsTrigger value="manual">Manual Entry</TabsTrigger>
            </TabsList>

            <TabsContent value="url" className="space-y-3">
              <div className="flex gap-2">
                <Input
                  placeholder="https://jobs.example.com/senior-engineer"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  className="flex-1"
                />
                <Button onClick={handleScrape} disabled={!url || isExtracting}>
                  {scrapeMut.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                  Extract
                </Button>
              </div>
            </TabsContent>

            <TabsContent value="text" className="space-y-3">
              <Textarea
                placeholder="Paste the full job description text here..."
                value={rawText}
                onChange={(e) => setRawText(e.target.value)}
                rows={8}
              />
              <Button onClick={handleParse} disabled={!rawText || isExtracting}>
                {parseMut.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                Extract
              </Button>
            </TabsContent>

            <TabsContent value="manual">
              {!extracted && (
                <Button variant="secondary" onClick={() => fillMyself('manual')}>
                  Enter details manually
                </Button>
              )}
            </TabsContent>
          </Tabs>
        </CardContent>
      </Card>

      {earlier && (
        <div className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
          <span>The form for {earlier.form.title.trim() || 'the earlier posting'} is kept.</span>
          <Button variant="outline" size="sm" onClick={putBack} disabled={isExtracting}>
            Put it back
          </Button>
        </div>
      )}

      {extracted && (
        <Card>
          <CardHeader>
            <CardTitle className="text-lg">
              {marks === 'draft' ? 'Review and edit' : 'Enter details'}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <fieldset disabled={isExtracting} className="space-y-4">
              {neededLine && <p className="text-sm text-destructive">{neededLine}</p>}
              <div className="space-y-2">
                <Label htmlFor="title">Job Title</Label>
                <Input {...fieldProps('title')} />
                {mark('title')}
              </div>
              <div className="space-y-2">
                <Label htmlFor="company">Company</Label>
                <Input {...fieldProps('company')} />
                {mark('company')}
              </div>
              <div className="space-y-2">
                <Label htmlFor="description">Description</Label>
                <Textarea {...fieldProps('description')} rows={10} />
                {mark('description')}
                {wholeText && (
                  <p className="text-sm text-muted-foreground">
                    {source?.startsWith('url:')
                      ? 'This is the whole text of the page. Cut it down to the posting if you like.'
                      : 'This is the whole text you gave. Cut it down to the posting if you like.'}
                  </p>
                )}
              </div>

              <div className="space-y-2">
                <Label htmlFor="source_url">Web address (optional)</Label>
                <Input
                  id="source_url"
                  value={form.source_url ?? ''}
                  onChange={(e) => setForm({ ...form, source_url: e.target.value || null })}
                />
              </div>

              {saveError && (
                <Alert variant="destructive">
                  <AlertDescription>{saveError}</AlertDescription>
                </Alert>
              )}

              <div className="flex gap-2 pt-2">
                <Button
                  onClick={handleSave}
                  disabled={empty.length > 0 || createMut.isPending || isExtracting}
                >
                  {createMut.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                  Save Job Posting
                </Button>
                <Button variant="outline" onClick={() => navigate('/app/job-postings')}>
                  Cancel
                </Button>
              </div>
            </fieldset>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
