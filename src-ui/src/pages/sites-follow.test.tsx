import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import SitesPage from '@/pages/sites';
import { DraftsProvider } from '@/contexts/drafts-context';
import * as api from '@/services/api';
import type { SiteResponse, SiteStatus } from '@/types/api';

vi.mock('@/services/api', () => ({
  getSites: vi.fn(),
  generatePortfolio: vi.fn(),
  retrySite: vi.fn(),
}));
vi.mock('@/hooks/use-job-postings', () => ({ useJobPostings: () => ({ data: [] }) }));
vi.mock('@/components/ThemeGallery', () => ({ ThemeGallery: () => null }));
vi.mock('@/components/PreviewModal', () => ({ PreviewModal: () => null }));

const getSites = vi.mocked(api.getSites);
const generatePortfolio = vi.mocked(api.generatePortfolio);
const retrySite = vi.mocked(api.retrySite);
const URL = 'https://sites.example.com/jane';
const REASON = 'The build took longer than 5 minutes.';

function site(status: SiteStatus, over: Partial<SiteResponse> = {}): SiteResponse {
  return {
    id: '1',
    slug: 'jane',
    type: 'portfolio',
    theme: 'onyx',
    status,
    error_message: status === 'failed' ? REASON : null,
    output_path: 'jane',
    public_url: URL,
    stale: false,
    job_posting_id: null,
    generated_at: status === 'ready' ? '2026-12-15T12:00:00Z' : null,
    created_at: '2026-12-15T12:00:00Z',
    revision: 1,
    edited: false,
    build_from: 'profile',
    updated_at: '2026-12-15T12:00:00Z',
    ...over,
  };
}

// The app's own defaults (main.tsx): one retry, with its delay.
function renderPage() {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { staleTime: 30_000, retry: 1 } } })}
    >
      <DraftsProvider personId="p1">
        <MemoryRouter>
          <SitesPage />
        </MemoryRouter>
      </DraftsProvider>
    </QueryClientProvider>
  );
}

const POLL = 3100;
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

// A list request that never answers until the client's 10 s limit ends it.
const hangs = () =>
  new Promise<SiteResponse[]>((_, reject) => setTimeout(() => reject(new Error('timeout')), 10_000));

async function generate() {
  fireEvent.click(screen.getByRole('button', { name: 'Generate Portfolio' }));
  fireEvent.click(screen.getByRole('button', { name: 'Generate' }));
  await pass(0);
}

async function followToReady() {
  expect(screen.getByText('Queued')).toBeInTheDocument();
  getSites.mockResolvedValue([site('generating')]);
  await pass(POLL + 20_000);
  expect(screen.getByText('Generating')).toBeInTheDocument();
  getSites.mockResolvedValue([site('ready')]);
  await pass(POLL);
  expect(screen.getByRole('link', { name: /Visit/ })).toHaveAttribute('href', URL);
}

beforeEach(() => {
  vi.useFakeTimers();
  getSites.mockReset();
  generatePortfolio.mockReset();
  retrySite.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('Sites page when the list request after Generate does not answer', () => {
  it('goes on to Ready after the first list request fails, even with its retry', async () => {
    getSites.mockResolvedValueOnce([]);
    renderPage();
    await pass(0);

    generatePortfolio.mockResolvedValue(site('queued'));
    getSites.mockRejectedValue(new Error('Network Error'));
    await generate();
    await pass(1500); // the retry fails as well
    expect(screen.getByText('Queued')).toBeInTheDocument();

    await followToReady();
  });

  it('goes on to Ready after the first list request hangs until its time limit', async () => {
    getSites.mockResolvedValueOnce([]);
    renderPage();
    await pass(0);

    generatePortfolio.mockResolvedValue(site('queued'));
    getSites.mockImplementation(hangs);
    await generate();
    expect(screen.getByText('Queued')).toBeInTheDocument();

    await followToReady();
  });

  it('keeps the new row when the list answer that was already on its way arrives late', async () => {
    let late!: (rows: SiteResponse[]) => void;
    getSites.mockResolvedValueOnce([]);
    renderPage();
    await pass(0);
    // Coming back to the window asks for the list again; that answer is the late one.
    await pass(31_000);
    getSites.mockImplementationOnce(() => new Promise((resolve) => (late = resolve)));
    await act(async () => void window.dispatchEvent(new Event('visibilitychange')));
    expect(getSites).toHaveBeenCalledTimes(2);

    generatePortfolio.mockResolvedValue(site('queued'));
    getSites.mockRejectedValue(new Error('Network Error'));
    await generate();
    await act(async () => late([]));
    expect(screen.getByText('Queued')).toBeInTheDocument();

    await followToReady();
  });

  it('shows a site the server already failed, with its reason, and closes the dialog', async () => {
    getSites.mockResolvedValueOnce([]);
    renderPage();
    await pass(0);

    generatePortfolio.mockResolvedValue(site('failed', { error_message: 'The queue is down.' }));
    getSites.mockImplementation(hangs);
    await generate();
    expect(screen.getByText('Failed')).toBeInTheDocument();
    expect(screen.getByText('The queue is down.')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('Sites page, Retry and the reason of a failed site', () => {
  const targeted = site('failed', { id: 'abc', type: 'targeted', job_posting_id: 'job-1' });

  it('shows the reason as text in the row', async () => {
    getSites.mockResolvedValue([targeted]);
    renderPage();
    await pass(0);
    expect(screen.getByText(REASON)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Delete site' })).toBeInTheDocument();
  });

  it('retries a failed targeted site by its id and follows it to Ready', async () => {
    getSites.mockResolvedValue([targeted]);
    renderPage();
    await pass(0);

    retrySite.mockResolvedValue({ ...targeted, status: 'queued', error_message: null });
    getSites.mockRejectedValue(new Error('Network Error'));
    fireEvent.click(screen.getByRole('button', { name: 'Retry generation' }));
    await pass(0);
    expect(retrySite).toHaveBeenCalledWith('abc');
    expect(screen.getByText('Queued')).toBeInTheDocument();
    expect(screen.queryByText(REASON)).toBeNull();

    getSites.mockResolvedValue([{ ...targeted, status: 'ready', error_message: null }]);
    await pass(POLL + 3000);
    expect(screen.getByRole('link', { name: /Visit/ })).toBeInTheDocument();
  });

  it('is disabled while it runs and shows its error when it fails', async () => {
    getSites.mockResolvedValue([targeted]);
    renderPage();
    await pass(0);

    let reject!: (e: unknown) => void;
    retrySite.mockImplementation(() => new Promise((_, r) => (reject = r)));
    fireEvent.click(screen.getByRole('button', { name: 'Retry generation' }));
    await pass(0);
    expect(screen.getByRole('button', { name: 'Retry generation' })).toBeDisabled();

    await act(async () => reject({ response: { data: { detail: 'Only a failed site can be retried.' } } }));
    expect(screen.getByText('Only a failed site can be retried.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry generation' })).toBeEnabled();
  });
});
