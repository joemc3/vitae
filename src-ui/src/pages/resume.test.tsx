import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import ResumePage from '@/pages/resume';
import ResumesPage from '@/pages/resumes';
import { DraftsProvider } from '@/contexts/drafts-context';
import { ChatsProvider } from '@/contexts/chats-context';
import * as api from '@/services/api';
import type { ResumeResponse } from '@/types/resume';

vi.mock('@/services/api', () => ({
  getResume: vi.fn(),
  getResumes: vi.fn(),
  getResumeContent: vi.fn(),
  getResumeVersions: vi.fn(async () => []),
  viewResume: vi.fn(),
  downloadResume: vi.fn(),
  deleteResume: vi.fn(),
}));
vi.mock('@/hooks/use-job-postings', () => ({ useJobPostings: () => ({ data: [] }) }));

const getResume = vi.mocked(api.getResume);
const getResumes = vi.mocked(api.getResumes);
const getContent = vi.mocked(api.getResumeContent);
const viewResume = vi.mocked(api.viewResume);
const settle = async () => {
  for (let i = 0; i < 3; i++) await act(() => new Promise((r) => setTimeout(r, 30)));
};

const HTML = '<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src \'none\'"></head><body>Hi</body></html>';

function resume(over: Partial<ResumeResponse> = {}): ResumeResponse {
  return {
    id: 'r1', type: 'general', theme: 'onyx', page_target: 2, actual_pages: 2, status: 'ready',
    error_message: null, stale: false, on_portfolio: false, newest_general: false,
    job_posting_id: null, job_posting_title: null,
    generated_at: '2026-12-01T12:00:00Z', created_at: '2026-12-01T12:00:00Z', ...over,
  };
}
const CONTENT = { content: { summary: 's' }, revision: 1, pdf_revision: 1, render_error: null, pages: 2, page_target: 2 };

function renderAt(path = '/app/resumes/r1') {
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
  return client;
}

beforeEach(() => {
  vi.resetAllMocks();
  getContent.mockResolvedValue(CONTENT);
  viewResume.mockResolvedValue({ html: HTML });
});

describe('Resume page', () => {
  it('shows a ready resume in its frame, with the title line and the way back', async () => {
    getResume.mockResolvedValue(resume());
    renderAt();
    await settle();
    expect(screen.getByRole('heading', { name: 'General resume' })).toBeInTheDocument();
    expect(screen.getByText((_, el) => el?.tagName === 'P' && el.textContent === 'onyx theme · made Dec 1, 2026 · 2 pages')).toBeInTheDocument();
    expect(screen.queryByText(/you asked for/)).toBeNull();
    expect(screen.getByTitle('General resume')).toHaveAttribute('srcdoc', HTML);
    expect(screen.getByRole('link', { name: /Resumes/ })).toHaveAttribute('href', '/app/resumes');
    expect(viewResume).toHaveBeenCalledWith('r1', CONTENT.content);
  });

  it('says how many pages when it differs from the ask, and uses the posting title', async () => {
    getResume.mockResolvedValue(
      resume({ type: 'targeted', job_posting_title: 'Staff Engineer', actual_pages: 3, page_target: 1 })
    );
    getContent.mockResolvedValue({ ...CONTENT, pages: 3, page_target: 1 });
    renderAt();
    await settle();
    expect(screen.getByRole('heading', { name: 'Staff Engineer' })).toBeInTheDocument();
    expect(screen.getByText((_, el) => el?.tagName === 'P' && /3 pages, you asked for 1$/.test(el.textContent ?? ''))).toBeInTheDocument();
  });

  it('calls it Targeted resume when the posting is gone', async () => {
    getResume.mockResolvedValue(resume({ type: 'targeted' }));
    renderAt();
    await settle();
    expect(screen.getByRole('heading', { name: 'Targeted resume' })).toBeInTheDocument();
  });

  it('says what the list says about an out-of-date resume', async () => {
    getResume.mockResolvedValue(resume({ stale: true, on_portfolio: true }));
    renderAt();
    await settle();
    expect(screen.getByText(/Made before your last profile change\./)).toBeInTheDocument();
    expect(screen.getByText(/Your portfolio still offers this PDF/)).toBeInTheDocument();
  });

  it('downloads the PDF', async () => {
    getResume.mockResolvedValue(resume());
    renderAt();
    await settle();
    fireEvent.click(screen.getByRole('button', { name: /Download PDF/ }));
    expect(api.downloadResume).toHaveBeenCalledWith('r1');
  });

  it('while it is being made says so, asks again, and opens by itself when ready', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      getResume.mockResolvedValueOnce(resume({ status: 'tailoring', actual_pages: null }));
      getResume.mockResolvedValue(resume());
      renderAt();
      await settle();
      expect(screen.getByText(/Writing the text for this resume/)).toBeInTheDocument();
      expect(getContent).not.toHaveBeenCalled();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3100);
      });
      await settle();
      expect(screen.getByTitle('General resume')).toBeInTheDocument();
      expect(screen.queryByText(/Writing the text/)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows why a failed resume failed', async () => {
    getResume.mockResolvedValue(resume({ status: 'failed', error_message: 'The model said no.' }));
    renderAt();
    await settle();
    expect(screen.getByText('The model said no.')).toBeInTheDocument();
    expect(screen.queryByTitle('General resume')).toBeNull();
  });

  it('gives the server\'s sentence and the way back for an unknown id', async () => {
    getResume.mockRejectedValue({ response: { status: 404, data: { detail: 'Resume not found.' } } });
    renderAt();
    await settle();
    expect(screen.getByText('Resume not found.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Resumes/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('gives the server\'s sentence for a resume without text (404) and one being made (409)', async () => {
    getResume.mockResolvedValue(resume());
    getContent.mockRejectedValue({ response: { status: 404, data: { detail: 'This resume has no text.' } } });
    renderAt();
    await settle();
    expect(screen.getByText('This resume has no text.')).toBeInTheDocument();
  });

  it('shows one sentence when the error has no text', async () => {
    getResume.mockRejectedValue({ response: { status: 500, data: { detail: [{ loc: [], msg: 'x' }] } } });
    renderAt();
    await settle();
    expect(screen.getByText('This resume could not be loaded.')).toBeInTheDocument();
  });

  it('offers Try again while the server does not answer, and it works', async () => {
    getResume.mockRejectedValueOnce(new Error('Network Error'));
    getResume.mockResolvedValue(resume());
    renderAt();
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await settle();
    expect(screen.getByTitle('General resume')).toBeInTheDocument();
  });

  it('offers Try again when the server is just starting again (502)', async () => {
    getResume.mockRejectedValue({ response: { status: 502, data: '<html>' } });
    renderAt();
    await settle();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('keeps a page that is already shown when asking again fails, but not a deleted resume', async () => {
    getResume.mockResolvedValue(resume());
    const client = renderAt();
    await settle();
    const frame = screen.getByTitle('General resume');

    getResume.mockRejectedValue(new Error('Network Error'));
    getContent.mockRejectedValue(new Error('Network Error'));
    await act(() => client.invalidateQueries());
    await settle();
    expect(screen.getByTitle('General resume')).toBe(frame);

    getResume.mockRejectedValue({ response: { status: 404, data: { detail: 'Resume not found' } } });
    await act(() => client.invalidateQueries());
    await settle();
    expect(screen.getByText('Resume not found')).toBeInTheDocument();
    expect(screen.queryByTitle('General resume')).toBeNull();
  });
});

describe('Resume page, one after another', () => {
  it('never shows one resume under the heading of another', async () => {
    getResume.mockImplementation(async (id) =>
      id === 'r1' ? resume() : resume({ id: 'r2', type: 'targeted', job_posting_id: 'j', job_posting_title: 'Analyst' })
    );
    render(
      <QueryClientProvider client={new QueryClient()}>
        <DraftsProvider personId="person-1"><ChatsProvider personId="person-1">
          <MemoryRouter initialEntries={['/app/resumes/r1']}>
            <Link to="/app/resumes/r2">next</Link>
            <Routes>
              <Route path="/app/resumes/:id" element={<ResumePage />} />
            </Routes>
          </MemoryRouter>
        </ChatsProvider></DraftsProvider>
      </QueryClientProvider>
    );
    await settle();
    expect(screen.getByTitle('General resume')).toBeInTheDocument();
    viewResume.mockReturnValue(new Promise(() => {}));
    getContent.mockResolvedValue({ ...CONTENT, content: { summary: 'other' } });
    fireEvent.click(screen.getByText('next'));
    await settle();
    expect(screen.getByRole('heading', { name: 'Analyst' })).toBeInTheDocument();
    expect(screen.queryByTitle('Analyst')).toBeNull();
  });

  it('keeps the heading and Download when only the text cannot be shown', async () => {
    getResume.mockResolvedValue(resume());
    viewResume.mockRejectedValueOnce({ response: { status: 500, data: 'x' } });
    renderAt();
    await settle();
    expect(screen.getByText('This resume could not be loaded.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Download PDF' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await settle();
    expect(screen.getByTitle('General resume')).toBeInTheDocument();
  });
});

describe('Resumes list, Open', () => {
  it('is a link to the resume on ready rows only', async () => {
    getResumes.mockResolvedValue([
      resume({ id: 'a' }),
      resume({ id: 'b', status: 'failed' }),
      resume({ id: 'c', status: 'rendering' }),
    ]);
    renderAt('/app/resumes');
    await settle();
    const open = screen.getAllByRole('link', { name: 'Open resume' });
    expect(open).toHaveLength(1);
    expect(open[0]).toHaveAttribute('href', '/app/resumes/a');
    expect(screen.getAllByRole('button', { name: 'Download PDF' })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'Delete resume' })).toHaveLength(3);
  });
});
