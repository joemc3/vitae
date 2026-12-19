import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import ResumesPage from '@/pages/resumes';
import { DraftsProvider } from '@/contexts/drafts-context';
import { ChatsProvider } from '@/contexts/chats-context';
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
    newest_general: false,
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
      <DraftsProvider personId="person-1"><ChatsProvider personId="person-1"><MemoryRouter>{page}</MemoryRouter></ChatsProvider></DraftsProvider>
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
    revision: 1, edited: false, build_from: 'profile',
  };

  const OLD_LINE = /Your general resume was made before your last profile change\. The portfolio offers it to visitors until you make a new one under/;
  const regenerate = async (resumes: ResumeResponse[], sites: SiteResponse[] = [portfolio]) => {
    getSites.mockResolvedValue(sites);
    getResumes.mockResolvedValue(resumes);
    renderPage(<SitesPage />);
    await settle();
    fireEvent.click(screen.getByRole('button', { name: sites.length ? 'Regenerate Portfolio' : 'Generate Portfolio' }));
  };

  it('says in the Regenerate dialog when the general resume is older than the profile', async () => {
    await regenerate([resume({ stale: true, on_portfolio: true, newest_general: true })]);
    expect(screen.getByText(OLD_LINE)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Resumes' })).toHaveAttribute('href', '/app/resumes');
  });

  it('says it although the present page has no link to it', async () => {
    await regenerate([resume({ stale: true, on_portfolio: false, newest_general: true })]);
    expect(screen.getByText(OLD_LINE)).toBeInTheDocument();
  });

  it('says it in the dialog of a first portfolio too', async () => {
    await regenerate([resume({ stale: true, newest_general: true })], []);
    expect(screen.getByText(OLD_LINE)).toBeInTheDocument();
  });

  it('says nothing when the general resume is current', async () => {
    await regenerate([resume({ on_portfolio: true, newest_general: true })]);
    expect(screen.queryByText(OLD_LINE)).toBeNull();
  });

  it('judges by the newest ready general resume: a newer fresh one beside an older stale one says nothing', async () => {
    await regenerate([
      resume({ id: 'old', stale: true, generated_at: '2026-11-01T12:00:00Z' }),
      resume({ id: 'new', stale: false, newest_general: true, generated_at: '2026-12-02T12:00:00Z' }),
    ]);
    expect(screen.queryByText(OLD_LINE)).toBeNull();
  });

  it('says nothing for a stale targeted resume alone', async () => {
    await regenerate([resume({ stale: true, type: 'targeted', job_posting_id: 'j1' })]);
    expect(screen.queryByText(OLD_LINE)).toBeNull();
  });

  it('works as before when the resume list cannot be loaded', async () => {
    getSites.mockResolvedValue([portfolio]);
    getResumes.mockRejectedValue(new Error('Network Error'));
    renderPage(<SitesPage />);
    await settle();
    expect(screen.getByRole('link', { name: /Visit/ })).toBeInTheDocument();
    expect(screen.queryByText(/Failed to load/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Regenerate Portfolio' }));
    expect(screen.getByRole('button', { name: 'Regenerate' })).toBeEnabled();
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
