import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import ResumesPage from '@/pages/resumes';
import SitesPage from '@/pages/sites';
import * as api from '@/services/api';
import type { ResumeResponse } from '@/types/resume';
import type { SiteResponse } from '@/types/api';

vi.mock('@/services/api', () => ({
  getResumes: vi.fn(),
  getSites: vi.fn(),
  generatePortfolio: vi.fn(),
  deleteResume: vi.fn(),
  downloadResume: vi.fn(),
}));
vi.mock('@/hooks/use-job-postings', () => ({ useJobPostings: () => ({ data: [] }) }));
vi.mock('@/components/ThemeGallery', () => ({ ThemeGallery: () => null }));
vi.mock('@/components/PreviewModal', () => ({ PreviewModal: () => null }));

const getResumes = vi.mocked(api.getResumes);
const getSites = vi.mocked(api.getSites);
const generatePortfolio = vi.mocked(api.generatePortfolio);
const lastButton = () => {
  const all = screen.getAllByRole('button');
  return all[all.length - 1];
};
const settle = () => act(() => new Promise((r) => setTimeout(r, 20)));

function resume(over: Partial<ResumeResponse>): ResumeResponse {
  return {
    id: 'r1',
    type: 'general',
    theme: 'plain',
    page_target: 2,
    actual_pages: 2,
    status: 'ready',
    error_message: null,
    stale: false,
    on_portfolio: false,
    job_posting_id: null,
    job_posting_title: null,
    generated_at: '2026-12-01T12:00:00Z',
    created_at: '2026-12-01T12:00:00Z',
    ...over,
  };
}

function renderPage(page: React.ReactElement) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>{page}</MemoryRouter>
    </QueryClientProvider>
  );
}

const MADE_BEFORE = 'Made before your last profile change.';
const STILL_OFFERS = /Your portfolio still offers this PDF; make a new general resume to replace it\./;

beforeEach(() => {
  getResumes.mockReset();
  getSites.mockReset();
  generatePortfolio.mockReset();
});

describe('Resumes page, after a profile change', () => {
  it('says in text on the row that a stale resume is older than the profile', async () => {
    getResumes.mockResolvedValue([resume({ stale: true })]);
    renderPage(<ResumesPage />);
    await settle();
    expect(screen.getByText(MADE_BEFORE)).toBeInTheDocument();
    expect(screen.queryByText(STILL_OFFERS)).toBeNull();
  });

  it('adds that the portfolio still offers the PDF when it does', async () => {
    getResumes.mockResolvedValue([resume({ stale: true, on_portfolio: true })]);
    renderPage(<ResumesPage />);
    await settle();
    expect(screen.getByText(STILL_OFFERS)).toBeInTheDocument();
  });

  it('says nothing about a resume that is not stale, or not ready', async () => {
    getResumes.mockResolvedValue([
      resume({ id: 'a' }),
      resume({ id: 'b', stale: true, status: 'rendering' }),
      resume({ id: 'c', stale: true, status: 'failed' }),
    ]);
    renderPage(<ResumesPage />);
    await settle();
    expect(screen.queryByText(MADE_BEFORE)).toBeNull();
  });

  it('says what happens to the link before deleting the PDF the portfolio offers', async () => {
    getResumes.mockResolvedValue([resume({ on_portfolio: true })]);
    renderPage(<ResumesPage />);
    await settle();
    fireEvent.click(lastButton()); // the row's delete button
    expect(screen.getByText(/gives your next newest general resume, or stops working if there is no other/)).toBeInTheDocument();
  });

  it('says nothing of the portfolio when deleting another resume', async () => {
    getResumes.mockResolvedValue([resume({})]);
    renderPage(<ResumesPage />);
    await settle();
    fireEvent.click(lastButton());
    expect(screen.queryByText(/portfolio/)).toBeNull();
  });
});

describe('Sites page', () => {
  const portfolio: SiteResponse = {
    id: '1', slug: 'jane', type: 'portfolio', theme: 'onyx', status: 'ready', error_message: null,
    output_path: 'jane', public_url: 'https://sites.example.com/jane', stale: false, job_posting_id: null,
    generated_at: '2026-12-15T12:00:00Z', created_at: '2026-12-15T12:00:00Z', updated_at: '2026-12-15T12:00:00Z',
  };

  it('says in the Regenerate dialog when the offered resume is older than the profile', async () => {
    getSites.mockResolvedValue([portfolio]);
    getResumes.mockResolvedValue([resume({ stale: true, on_portfolio: true })]);
    renderPage(<SitesPage />);
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Regenerate Portfolio' }));
    expect(screen.getByText(/older than your profile/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Resumes' })).toHaveAttribute('href', '/app/resumes');
  });

  it('says nothing when the offered resume is current', async () => {
    getSites.mockResolvedValue([portfolio]);
    getResumes.mockResolvedValue([resume({ on_portfolio: true })]);
    renderPage(<SitesPage />);
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Regenerate Portfolio' }));
    expect(screen.queryByText(/older than your profile/)).toBeNull();
  });

  it('works as before when the resume list cannot be loaded', async () => {
    getSites.mockResolvedValue([portfolio]);
    getResumes.mockRejectedValue(new Error('Network Error'));
    renderPage(<SitesPage />);
    await settle();
    expect(screen.getByRole('link', { name: /Visit/ })).toBeInTheDocument();
    expect(screen.queryByText(/Failed to load/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Regenerate Portfolio' }));
    expect(screen.getByRole('button', { name: 'Generate' })).toBeEnabled();
  });

  async function generateRefused(status: number, detail: string) {
    getSites.mockResolvedValue([]);
    getResumes.mockResolvedValue([]);
    generatePortfolio.mockRejectedValue({ response: { status, data: { detail } } });
    renderPage(<SitesPage />);
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Generate Portfolio' }));
    fireEvent.click(screen.getByRole('button', { name: 'Generate' }));
    await settle();
  }

  it('shows the server\'s own sentence for an address that is another portfolio\'s, with the link to Settings', async () => {
    const sentence = 'The address /jane already belongs to another portfolio. Choose another username in Settings.';
    await generateRefused(409, sentence);
    expect(screen.getByText(new RegExp(sentence.replace(/[.]/g, '\\.')))).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to Settings', hidden: true })).toHaveAttribute('href', '/app/settings');
  });

  it('keeps the text for no username set', async () => {
    await generateRefused(400, 'Set a username before generating sites.');
    expect(screen.getByText(/You need to set a username in Settings before generating sites\./)).toBeInTheDocument();
  });
});
