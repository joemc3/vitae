import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import SitesPage from '@/pages/sites';
import { DraftsProvider } from '@/contexts/drafts-context';
import * as api from '@/services/api';
import type { SiteResponse, SiteStatus } from '@/types/api';

vi.mock('@/services/api', () => ({ getSites: vi.fn(), generatePortfolio: vi.fn() }));
vi.mock('@/hooks/use-job-postings', () => ({ useJobPostings: () => ({ data: [] }) }));
vi.mock('@/components/ThemeGallery', () => ({ ThemeGallery: () => null }));
vi.mock('@/components/PreviewModal', () => ({ PreviewModal: () => null }));

const getSites = vi.mocked(api.getSites);
const generatePortfolio = vi.mocked(api.generatePortfolio);
const URL = 'https://sites.example.com/jane';

function site(status: SiteStatus): SiteResponse {
  return {
    id: '1',
    slug: 'jane',
    type: 'portfolio',
    theme: 'onyx',
    status,
    error_message: null,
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
  };
}

function renderPage() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <DraftsProvider personId="p1">
        <MemoryRouter>
          <SitesPage />
        </MemoryRouter>
      </DraftsProvider>
    </QueryClientProvider>
  );
}

// The page asks every 3 s; a little more lets the answer reach the screen.
const POLL = 3100;
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  vi.useFakeTimers();
  getSites.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('Sites page, through one generation', () => {
  it('follows a new portfolio from queued to its Visit link without a reload', async () => {
    getSites.mockResolvedValue([]);
    renderPage();
    await pass(0);

    generatePortfolio.mockResolvedValue(site('queued'));
    getSites.mockResolvedValue([site('queued')]);
    fireEvent.click(screen.getByRole('button', { name: 'Generate Portfolio' }));
    fireEvent.click(screen.getByRole('button', { name: 'Generate' }));
    await pass(0);
    expect(screen.getByText('Queued')).toBeInTheDocument();

    getSites.mockResolvedValue([site('generating')]);
    await pass(POLL);
    const badge = screen.getByText('Generating');
    expect(badge.querySelector('.animate-spin')).not.toBeNull();
    expect(screen.queryByRole('link', { name: /Visit/ })).toBeNull();

    getSites.mockResolvedValue([site('ready')]);
    await pass(POLL);
    expect(screen.getByText('Ready')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Visit/ })).toHaveAttribute('href', URL);

    // Nothing is left to wait for, so the page stops asking.
    const calls = getSites.mock.calls.length;
    await pass(30000);
    expect(getSites.mock.calls.length).toBe(calls);
  });

  it('stops at a failed site and gives it no link', async () => {
    getSites.mockResolvedValue([site('generating')]);
    renderPage();
    await pass(0);
    getSites.mockResolvedValue([site('failed')]);
    await pass(POLL);
    expect(screen.getByText('Failed')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Visit/ })).toBeNull();
  });

  it('offers no theme preview while that does not work', async () => {
    getSites.mockResolvedValue([]);
    renderPage();
    await pass(0);
    for (const open of ['Generate Portfolio', 'Generate Targeted']) {
      fireEvent.click(screen.getByRole('button', { name: open }));
      expect(screen.getByRole('button', { name: 'Generate' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Preview/ })).toBeNull();
      fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
      await pass(0);
    }
  });
});
