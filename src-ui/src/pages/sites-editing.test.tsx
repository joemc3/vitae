import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import SitesPage from '@/pages/sites';
import { DraftsProvider, useDrafts } from '@/contexts/drafts-context';
import * as api from '@/services/api';
import type { SiteResponse } from '@/types/api';

vi.mock('@/services/api', () => ({
  getSites: vi.fn(),
  generatePortfolio: vi.fn(),
  retrySite: vi.fn(),
  deleteSite: vi.fn(),
  isLeaving: vi.fn(() => false),
  isStoringStopped: vi.fn(() => false),
}));
vi.mock('@/hooks/use-job-postings', () => ({ useJobPostings: () => ({ data: [] }) }));
vi.mock('@/hooks/use-resumes', () => ({ useResumes: () => ({ data: [] }) }));
vi.mock('@/components/ThemeGallery', () => ({ ThemeGallery: () => null }));
vi.mock('@/components/PreviewModal', () => ({ PreviewModal: () => null }));

const getSites = vi.mocked(api.getSites);
const generatePortfolio = vi.mocked(api.generatePortfolio);
const deleteSite = vi.mocked(api.deleteSite);
const retrySite = vi.mocked(api.retrySite);

const settle = async () => {
  for (let i = 0; i < 3; i++) await act(() => new Promise((r) => setTimeout(r, 20)));
};

const portfolio = (over: Partial<SiteResponse> = {}): SiteResponse => ({
  id: 'p1', slug: 'perrin', type: 'portfolio', theme: 'onyx', status: 'ready', error_message: null,
  output_path: 'perrin', public_url: 'https://sites.example.com/perrin', stale: false, job_posting_id: null,
  has_content: true, revision: 1, edited: false, build_from: 'profile', generated_at: '2026-12-01T12:00:00Z',
  created_at: '2026-12-01T12:00:00Z', updated_at: '2026-12-01T12:00:00Z', ...over,
});

let drafts: ReturnType<typeof useDrafts>;
function Probe() {
  drafts = useDrafts();
  return null;
}
function renderList() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <DraftsProvider personId="person-1">
        <Probe />
        <MemoryRouter>
          <SitesPage />
        </MemoryRouter>
      </DraftsProvider>
    </QueryClientProvider>
  );
}
const openDialog = async () => {
  await settle();
  fireEvent.click(screen.getByRole('button', { name: 'Regenerate Portfolio' }));
};
const typeSomething = (id: string) =>
  act(() => {
    drafts.edit(`site:${id}`, { content: { basics: { name: 'Perrin Larkhollow' } }, revision: 1 }, (s) => ({
      ...s,
      now: { basics: { name: 'Perrin Larkhollow', summary: 'Typed' } },
    }));
  });

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(api.isLeaving).mockReturnValue(false);
  sessionStorage.clear();
});

describe('The Regenerate dialog', () => {
  it('says nothing of changes when the portfolio was not edited', async () => {
    getSites.mockResolvedValue([portfolio()]);
    renderList();
    await openDialog();
    const dialog = screen.getByRole('dialog');
    expect(dialog).not.toHaveTextContent(/changes/);
    expect(within(dialog).getByRole('button', { name: 'Regenerate' })).toBeEnabled();
  });

  it('says the changes made on the page are replaced and kept as an earlier version', async () => {
    getSites.mockResolvedValue([portfolio({ edited: true })]);
    renderList();
    await openDialog();
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent('The changes you made on this page are replaced. The old text is kept under Earlier versions.');
    expect(within(dialog).getByRole('button', { name: 'Regenerate' })).toBeEnabled();
  });

  it('refuses while the page has changes that are not saved, with a link to the page', async () => {
    getSites.mockResolvedValue([portfolio({ edited: true })]);
    renderList();
    await settle();
    typeSomething('p1');
    fireEvent.click(screen.getByRole('button', { name: 'Regenerate Portfolio' }));
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent('You have changes that are not saved. Save or discard them first.');
    expect(within(dialog).getByRole('link', { name: /portfolio's page/ })).toHaveAttribute('href', '/app/sites/p1');
    expect(within(dialog).getByRole('button', { name: 'Regenerate' })).toBeDisabled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Regenerate' }));
    expect(generatePortfolio).not.toHaveBeenCalled();
  });
});

describe('The rows', () => {
  it('says Publishing for a site whose text is being published, and Generating for one being made', async () => {
    getSites.mockResolvedValue([
      portfolio({ status: 'generating', build_from: 'content', edited: true }),
      portfolio({ id: 'p2', type: 'targeted', slug: 'abc', status: 'generating', build_from: 'profile' }),
    ]);
    renderList();
    await settle();
    expect(screen.getByText('Publishing')).toBeInTheDocument();
    expect(screen.getByText('Generating')).toBeInTheDocument();
  });

  it('forgets the draft of a deleted site, but only once the server deleted it', async () => {
    getSites.mockResolvedValue([portfolio({ id: 't1', type: 'targeted', slug: 'abc', job_posting_title: 'Staff Engineer' })]);
    let done: () => void = () => undefined;
    deleteSite.mockImplementation(() => new Promise<void>((r) => (done = r)));
    renderList();
    await settle();
    typeSomething('t1');
    expect(drafts.get('site:t1')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Delete site' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' }));
    await settle();
    expect(deleteSite).toHaveBeenCalledWith('t1');
    expect(drafts.get('site:t1')).toBeDefined();
    await act(async () => done());
    await settle();
    expect(drafts.get('site:t1')).toBeUndefined();
  });
});

describe('Retry on a failed row', () => {
  const failed = (over: Partial<SiteResponse> = {}) =>
    portfolio({ status: 'failed', error_message: 'No.', edited: true, build_from: 'profile', ...over });

  it('asks first when the saved text would be written anew, then retries', async () => {
    getSites.mockResolvedValue([failed()]);
    retrySite.mockResolvedValue(portfolio({ status: 'queued' }));
    renderList();
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Retry generation' }));
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent('Its text is written anew from your profile as it is now.');
    expect(dialog).toHaveTextContent('The changes you made on this page are replaced. The old text is kept under Earlier versions.');
    expect(retrySite).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Retry' }));
    await settle();
    expect(retrySite).toHaveBeenCalledWith('p1');
  });

  it('is off with unsaved changes', async () => {
    getSites.mockResolvedValue([failed()]);
    renderList();
    await settle();
    typeSomething('p1');
    fireEvent.click(screen.getByRole('button', { name: 'Retry generation' }));
    expect(within(screen.getByRole('dialog')).getByRole('button', { name: 'Retry' })).toBeDisabled();
  });

  it('retries without a question when nothing was edited, or the posting is gone', async () => {
    getSites.mockResolvedValue([failed({ edited: false }), failed({ id: 't1', type: 'targeted', job_posting_id: null })]);
    retrySite.mockResolvedValue(portfolio({ status: 'queued' }));
    renderList();
    await settle();
    for (const b of screen.getAllByRole('button', { name: 'Retry generation' })) fireEvent.click(b);
    await settle();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(retrySite).toHaveBeenCalledTimes(2);
  });
});
