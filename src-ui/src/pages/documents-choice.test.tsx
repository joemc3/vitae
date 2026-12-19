import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { ReactNode } from 'react';
import ResumePage from '@/pages/resume';
import ResumesPage from '@/pages/resumes';
import { DraftsProvider } from '@/contexts/drafts-context';
import { ChatsProvider } from '@/contexts/chats-context';
import * as api from '@/services/api';
import type { ResumeResponse } from '@/types/resume';
import type { DocumentResponse } from '@/types/api';

vi.mock('@/services/api', () => ({
  getResume: vi.fn(),
  getResumes: vi.fn(),
  getResumeContent: vi.fn(),
  getResumeVersions: vi.fn(async () => []),
  viewResume: vi.fn(),
  downloadResume: vi.fn(),
  deleteResume: vi.fn(),
  getDocuments: vi.fn(),
  getApiKeyStatus: vi.fn(),
  generateGeneralResume: vi.fn(),
  generateTargetedResume: vi.fn(),
}));
vi.mock('@/hooks/use-job-postings', () => ({
  useJobPostings: () => ({ data: [{ id: 'jp1', title: 'Gardener', company: 'Acme' }] }),
}));
// Radix's select needs a pointer that jsdom lacks: a native one stands in.
vi.mock('@/components/ui/select', () => ({
  Select: ({ value, onValueChange, children }: { value: string; onValueChange: (v: string) => void; children: ReactNode }) => (
    <select aria-label="pick" value={value} onChange={(e) => onValueChange(e.target.value)}>
      <option value="" />
      {children}
    </select>
  ),
  SelectTrigger: () => null,
  SelectValue: () => null,
  SelectContent: ({ children }: { children: ReactNode }) => <>{children}</>,
  SelectItem: ({ value, children }: { value: string; children: ReactNode }) => <option value={value}>{children}</option>,
}));

const getResume = vi.mocked(api.getResume);
const getResumes = vi.mocked(api.getResumes);
const getDocuments = vi.mocked(api.getDocuments);
const getKey = vi.mocked(api.getApiKeyStatus);
const genGeneral = vi.mocked(api.generateGeneralResume);
const genTargeted = vi.mocked(api.generateTargetedResume);
const settle = async () => {
  for (let i = 0; i < 3; i++) await act(() => new Promise((r) => setTimeout(r, 30)));
};

const HTML = '<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src \'none\'"></head><body>Hi</body></html>';
const CONTENT = { content: { summary: 's' }, revision: 1, pdf_revision: 1, render_error: null, pages: 2, page_target: 2 };

function doc(id: string, filename: string, over: Partial<DocumentResponse> = {}): DocumentResponse {
  return {
    id, filename, content_type: 'application/pdf', file_size: 10, status: 'completed', error_message: null,
    parsed_text: 'Some words', created_at: '2026-12-01T12:00:00Z', updated_at: '2026-12-01T12:00:00Z', ...over,
  };
}
function resume(over: Partial<ResumeResponse> = {}): ResumeResponse {
  return {
    id: 'r1', type: 'general', theme: 'onyx', page_target: 2, actual_pages: 2, status: 'ready',
    error_message: null, stale: false, on_portfolio: false, newest_general: false,
    job_posting_id: null, job_posting_title: null,
    generated_at: '2026-12-01T12:00:00Z', created_at: '2026-12-01T12:00:00Z', ...over,
  };
}

function renderAt(path: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <DraftsProvider personId="person-1"><ChatsProvider personId="person-1">
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path="/app/resumes" element={<ResumesPage />} />
            <Route path="/app/resumes/:id" element={<ResumePage />} />
          </Routes>
        </MemoryRouter>
      </ChatsProvider></DraftsProvider>
    </QueryClientProvider>
  );
}

const DOCS = [
  doc('d1', 'old.pdf', { created_at: '2026-11-01T12:00:00Z' }),
  doc('d2', 'new.docx', { created_at: '2026-12-10T12:00:00Z' }),
  doc('d3', 'busy.pdf', { status: 'processing', parsed_text: null }),
  doc('d4', 'broken.pdf', { status: 'failed', parsed_text: null }),
  doc('d5', 'blank.txt', { parsed_text: '  ' }),
];

beforeEach(() => {
  vi.resetAllMocks();
  getResumes.mockResolvedValue([]);
  getDocuments.mockResolvedValue(DOCS);
  getKey.mockResolvedValue({ provider: 'anthropic', is_set: true, selected_model: 'm' });
  genGeneral.mockResolvedValue(resume());
  genTargeted.mockResolvedValue(resume());
});

async function openGeneral() {
  renderAt('/app/resumes');
  await settle();
  fireEvent.click(screen.getByRole('button', { name: /General Resume/ }));
  await settle();
}
const second = () => screen.getByRole('radio', { name: 'Only these documents' });
const generate = () => screen.getByRole('button', { name: 'Generate' });
const box = (name: string) => screen.getByRole('checkbox', { name: new RegExp(name) });

describe('the Made from choice in the general dialog', () => {
  it('starts with the whole profile and sends null', async () => {
    await openGeneral();
    expect(screen.getByRole('radio', { name: 'My whole profile' })).toBeChecked();
    expect(screen.queryByRole('checkbox')).toBeNull();
    fireEvent.click(generate());
    await settle();
    expect(genGeneral).toHaveBeenCalledWith({ theme: 'plain', page_target: 2, document_ids: null });
  });

  it('lists documents newest first, none ticked, with the reasons for the greyed ones', async () => {
    await openGeneral();
    fireEvent.click(second());
    const boxes = screen.getAllByRole('checkbox');
    expect(boxes.map((b) => (b as HTMLInputElement).checked)).toEqual([false, false, false, false, false]);
    const names = boxes.map((b) => b.closest('label')!.textContent);
    expect(names[0]).toContain('new.docx');
    expect(names[names.length - 1]).toContain('old.pdf');
    expect(box('busy.pdf')).toBeDisabled();
    expect(screen.getByText(/Still being read/)).toBeInTheDocument();
    expect(box('broken.pdf')).toBeDisabled();
    expect(screen.getByText(/Could not be read/)).toBeInTheDocument();
    expect(box('blank.txt')).toBeDisabled();
    expect(screen.getByText(/No text was found in it/)).toBeInTheDocument();
    expect(box('new.docx')).toBeEnabled();
    expect(screen.getByText(/Uses only what these documents say\./)).toBeInTheDocument();
  });

  it('keeps Generate off until something is ticked, then sends what is ticked', async () => {
    await openGeneral();
    fireEvent.click(second());
    expect(generate()).toBeDisabled();
    fireEvent.click(box('old.pdf'));
    fireEvent.click(box('new.docx'));
    expect(generate()).toBeEnabled();
    fireEvent.click(generate());
    await settle();
    expect(genGeneral).toHaveBeenCalledWith({ theme: 'plain', page_target: 2, document_ids: ['d1', 'd2'] });
  });

  it('keeps the ticks when going back to the whole profile and forth', async () => {
    await openGeneral();
    fireEvent.click(second());
    fireEvent.click(box('old.pdf'));
    fireEvent.click(screen.getByRole('radio', { name: 'My whole profile' }));
    expect(generate()).toBeEnabled();
    fireEvent.click(second());
    expect(box('old.pdf')).toBeChecked();
  });

  it('starts anew when the dialog is opened again', async () => {
    await openGeneral();
    fireEvent.click(second());
    fireEvent.click(box('old.pdf'));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: /General Resume/ }));
    await settle();
    expect(screen.getByRole('radio', { name: 'My whole profile' })).toBeChecked();
    fireEvent.click(second());
    expect(box('old.pdf')).not.toBeChecked();
  });

  it('makes a document that was being read choosable when it is ready', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      await openGeneral();
      fireEvent.click(second());
      expect(box('busy.pdf')).toBeDisabled();
      getDocuments.mockResolvedValue(DOCS.map((d) => (d.id === 'd3' ? { ...d, status: 'completed', parsed_text: 'Words' } : d)));
      await act(async () => { await vi.advanceTimersByTimeAsync(3500); });
      expect(box('busy.pdf')).toBeEnabled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('greys the second choice with the sentence when no model is set up', async () => {
    getKey.mockResolvedValue({ provider: 'anthropic', is_set: false, selected_model: null });
    await openGeneral();
    expect(second()).toBeDisabled();
    expect(screen.getByText('No AI model is set up. Add a key and choose a model in Settings.')).toBeInTheDocument();
  });

  it('greys nothing while it is not known whether a model is set up', async () => {
    getKey.mockReturnValue(new Promise(() => {}));
    await openGeneral();
    expect(second()).toBeEnabled();
  });

  it('greys the second choice when there are no documents', async () => {
    getDocuments.mockResolvedValue([]);
    await openGeneral();
    expect(second()).toBeDisabled();
    expect(screen.getByText('You have no documents yet. Upload some on the Documents page.')).toBeInTheDocument();
  });

  it('says it is loading, and offers Try again when the list failed', async () => {
    getDocuments.mockReturnValue(new Promise(() => {}));
    await openGeneral();
    fireEvent.click(second());
    expect(screen.getByText('Loading your documents…')).toBeInTheDocument();
  });

  it('offers Try again when the list could not be loaded', async () => {
    getDocuments.mockRejectedValueOnce(new Error('x'));
    await openGeneral();
    fireEvent.click(second());
    await settle();
    expect(screen.getByText('Your documents could not be loaded.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await settle();
    expect(box('old.pdf')).toBeEnabled();
  });

  it('shows the server sentence for a gone document and unticks it, keeping the rest', async () => {
    await openGeneral();
    fireEvent.click(second());
    fireEvent.click(box('old.pdf'));
    fireEvent.click(box('new.docx'));
    genGeneral.mockRejectedValue({ response: { status: 422, data: { detail: 'One of these documents is gone. Choose again.' } } });
    getDocuments.mockResolvedValue(DOCS.filter((d) => d.id !== 'd1'));
    fireEvent.click(generate());
    await settle();
    expect(screen.getByText('One of these documents is gone. Choose again.')).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: /old\.pdf/ })).toBeNull();
    expect(box('new.docx')).toBeChecked();
    genGeneral.mockResolvedValue(resume());
    fireEvent.click(generate());
    await settle();
    expect(genGeneral).toHaveBeenLastCalledWith({ theme: 'plain', page_target: 2, document_ids: ['d2'] });
  });

  it('never puts a list in the dialog when detail is not a sentence', async () => {
    await openGeneral();
    genGeneral.mockRejectedValue({ response: { status: 422, data: { detail: [{ loc: ['body'], msg: 'bad' }] } } });
    fireEvent.click(generate());
    await settle();
    expect(screen.getByText('Generation failed')).toBeInTheDocument();
  });
});

describe('the Made from choice in the targeted dialog', () => {
  it('sends null, and what is ticked', async () => {
    renderAt('/app/resumes');
    await settle();
    fireEvent.click(screen.getByRole('button', { name: /Targeted Resume/ }));
    await settle();
    fireEvent.change(screen.getAllByLabelText('pick')[0], { target: { value: 'jp1' } });
    expect(screen.getByRole('radio', { name: 'My whole profile' })).toBeChecked();
    fireEvent.click(generate());
    await settle();
    expect(genTargeted).toHaveBeenLastCalledWith({ job_posting_id: 'jp1', theme: 'plain', page_target: 1, document_ids: null });
    fireEvent.click(screen.getByRole('button', { name: /Targeted Resume/ }));
    await settle();
    fireEvent.change(screen.getAllByLabelText('pick')[0], { target: { value: 'jp1' } });
    fireEvent.click(second());
    expect(generate()).toBeDisabled();
    fireEvent.click(box('new.docx'));
    fireEvent.click(generate());
    await settle();
    expect(genTargeted).toHaveBeenLastCalledWith({ job_posting_id: 'jp1', theme: 'plain', page_target: 1, document_ids: ['d2'] });
  });
});

describe('the list of resumes', () => {
  const two = [{ id: 'a', name: 'a.pdf' }, { id: 'b', name: 'b.docx' }];
  it.each([
    ['ready', two, 'Made from 2 documents'],
    ['ready', [two[0]], 'Made from 1 document'],
    ['queued', two, 'Being made from 2 documents'],
    ['tailoring', two, 'Being made from 2 documents'],
    ['failed', two, 'Making it from 2 documents failed.'],
  ])('says for %s: %s', async (status, documents, words) => {
    getResumes.mockResolvedValue([resume({ status, documents })]);
    renderAt('/app/resumes');
    await settle();
    const el = screen.getByText(words);
    expect(el).toHaveAttribute('title', documents.map((d) => d.name).join(', '));
  });

  it('says nothing for the whole profile or an older API', async () => {
    getResumes.mockResolvedValue([resume({ id: 'x', documents: null }), resume({ id: 'y' })]);
    renderAt('/app/resumes');
    await settle();
    expect(screen.queryByText(/made from/i)).toBeNull();
  });

  it('shows the reading step in the badge', async () => {
    getResumes.mockResolvedValue([resume({ status: 'queued', step: 'reading', documents: two })]);
    renderAt('/app/resumes');
    await settle();
    expect(screen.getByText('Reading your documents')).toBeInTheDocument();
  });
});

describe('the resume page', () => {
  const two = [{ id: 'a', name: 'a.pdf' }, { id: 'b', name: 'b.docx' }];
  const open = async (r: ResumeResponse) => {
    getResume.mockResolvedValue(r);
    vi.mocked(api.getResumeContent).mockResolvedValue(CONTENT);
    vi.mocked(api.viewResume).mockResolvedValue({ html: HTML });
    renderAt('/app/resumes/r1');
    await settle();
  };

  it('names the documents and lists what was left out, closed at first', async () => {
    await open(resume({
      documents: two,
      left_out: [
        { section: 'skills', label: 'Go' }, { section: 'skills', label: 'Rust' },
        { section: 'experience', label: 'Cook at Diner' }, { section: 'volunteer', label: 'Helper at Shelter' },
      ],
    }));
    expect(screen.getByText('Made from 2 documents: a.pdf, b.docx')).toBeInTheDocument();
    const summary = screen.getByText('Left out: 4 entries of your profile');
    const details = summary.closest('details')!;
    expect(details.open).toBe(false);
    expect(within(details).getByText('This resume does not use them. Most likely the documents you chose do not mention them.')).toBeInTheDocument();
    expect(within(details).getByText('Go, Rust')).toBeInTheDocument();
    expect(within(details).getByText('Experience')).toBeInTheDocument();
    expect(within(details).getByText('Cook at Diner')).toBeInTheDocument();
    expect(within(details).getByText('Volunteer Experience')).toBeInTheDocument();
  });

  it('says so when nothing was left out', async () => {
    await open(resume({ documents: two, left_out: [] }));
    expect(screen.getByText('The documents you chose cover every entry of your profile.')).toBeInTheDocument();
  });

  it('shows nothing new for the whole profile, or for an older API', async () => {
    await open(resume({ documents: null, left_out: null }));
    expect(screen.queryByText(/Made from/)).toBeNull();
    expect(screen.queryByText(/Left out/)).toBeNull();
    expect(screen.getByTitle('General resume')).toBeInTheDocument();
  });

  it('says the documents are being read', async () => {
    await open(resume({ status: 'queued', step: 'reading', documents: two }));
    expect(screen.getByText(/Reading your documents\. This page opens by itself/)).toBeInTheDocument();
    expect(screen.getByText('Being made from 2 documents: a.pdf, b.docx')).toBeInTheDocument();
  });

  it('does not reload the frame when the details are opened', async () => {
    await open(resume({ documents: two, left_out: [{ section: 'skills', label: 'Go' }] }));
    const calls = vi.mocked(api.viewResume).mock.calls.length;
    const frame = screen.getByTitle('General resume');
    fireEvent.click(screen.getByText(/Left out: 1 entry/));
    await settle();
    expect(screen.getByTitle('General resume')).toBe(frame);
    expect(vi.mocked(api.viewResume).mock.calls.length).toBe(calls);
  });
});
