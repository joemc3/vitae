import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import ResumesPage from '@/pages/resumes';
import { DraftsProvider } from '@/contexts/drafts-context';
import { ChatsProvider } from '@/contexts/chats-context';
import SitesPage from '@/pages/sites';
import SettingsPage from '@/pages/settings';
import * as api from '@/services/api';

vi.mock('@/services/api', () => ({
  getResumes: vi.fn(),
  generateGeneralResume: vi.fn(),
  getSites: vi.fn(),
  getApiKeyStatus: vi.fn(),
  getModels: vi.fn(),
  getUsername: vi.fn(),
}));
vi.mock('@/hooks/use-job-postings', () => ({ useJobPostings: () => ({ data: [] }) }));
vi.mock('@/components/ThemeGallery', () => ({ ThemeGallery: () => null }));
vi.mock('@/components/PreviewModal', () => ({ PreviewModal: () => null }));

const NO_MODEL = 'No AI model is set up. Add a key and choose a model in Settings.';
const settle = () => act(() => new Promise((r) => setTimeout(r, 30)));

function renderPage(page: JSX.Element) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <DraftsProvider personId="person-1"><ChatsProvider personId="person-1"><MemoryRouter>{page}</MemoryRouter></ChatsProvider></DraftsProvider>
    </QueryClientProvider>
  );
}

const status = (provider: string, set: boolean, model: string | null) => ({
  provider,
  is_set: set,
  selected_model: model,
});

beforeEach(() => {
  vi.mocked(api.getResumes).mockReset();
  vi.mocked(api.generateGeneralResume).mockReset();
  vi.mocked(api.getSites).mockReset();
  vi.mocked(api.getApiKeyStatus).mockReset();
  vi.mocked(api.getModels).mockReset();
  vi.mocked(api.getUsername).mockResolvedValue({ username: 'jane' });
  vi.mocked(api.getResumes).mockResolvedValue([]);
});

const site = (over: object) => ({
  id: 's1',
  slug: 'abc',
  type: 'targeted',
  theme: 'minimal',
  status: 'ready',
  error_message: null,
  output_path: 'jane/abc',
  public_url: 'https://x.example/jane/abc',
  stale: false,
  job_posting_id: 'p1',
  tailored: false,
  generated_at: '2026-12-01T12:00:00Z',
  created_at: '2026-12-01T12:00:00Z',
  updated_at: '2026-12-01T12:00:00Z',
  ...over,
});

describe('Resumes, a failed one', () => {
  it('shows the reason on the row as text', async () => {
    vi.mocked(api.getResumes).mockResolvedValue([
      {
        id: 'r1',
        type: 'general',
        theme: 'plain',
        page_target: 2,
        actual_pages: null,
        status: 'failed',
        error_message: NO_MODEL,
        stale: false,
        on_portfolio: false,
        newest_general: false,
        job_posting_id: null,
        job_posting_title: null,
        generated_at: null,
        created_at: '2026-12-01T12:00:00Z',
      },
    ]);
    renderPage(<ResumesPage />);
    await settle();
    expect(screen.getByText(NO_MODEL)).toBeInTheDocument();
  });

  it('shows the 400 sentence in the create dialog', async () => {
    vi.mocked(api.getResumes).mockResolvedValue([]);
    vi.mocked(api.generateGeneralResume).mockRejectedValue({ response: { status: 400, data: { detail: NO_MODEL } } });
    renderPage(<ResumesPage />);
    await settle();
    fireEvent.click(screen.getByRole('button', { name: /General Resume/ }));
    await settle();
    fireEvent.click(screen.getByRole('button', { name: /^Generate$/ }));
    await settle();
    expect(screen.getByText(NO_MODEL)).toBeInTheDocument();
  });
});

describe('Sites, a targeted site without a model', () => {
  it('says on a ready row that it is not tailored, and not on a tailored one or a portfolio', async () => {
    vi.mocked(api.getSites).mockResolvedValue([
      site({ id: 's1', tailored: false }),
      site({ id: 's2', tailored: true, slug: 'def' }),
      site({ id: 's3', type: 'portfolio', tailored: null, slug: 'ghi' }),
    ] as never);
    renderPage(<SitesPage />);
    await settle();
    expect(screen.getAllByText(/Not tailored to the posting: no AI model was set up/)).toHaveLength(1);
    expect(screen.getByText(/shows your whole profile\. Set up a model in Settings, then make this site again/)).toBeInTheDocument();
  });

  it('says it in the dialog before the site is made, only when no model is set up', async () => {
    vi.mocked(api.getSites).mockResolvedValue([]);
    vi.mocked(api.getApiKeyStatus).mockImplementation(async (p: string) => status(p, false, null));
    renderPage(<SitesPage />);
    await settle();
    fireEvent.click(screen.getByRole('button', { name: /Generate Targeted/ }));
    await settle();
    expect(screen.getByText(/this site will not be tailored to the posting: it will show your whole profile/)).toBeInTheDocument();
  });

  it('stays quiet in the dialog when a model is set up', async () => {
    vi.mocked(api.getSites).mockResolvedValue([]);
    vi.mocked(api.getApiKeyStatus).mockImplementation(async (p: string) =>
      p === 'anthropic' ? status(p, true, 'claude-sonnet-5-5') : status(p, false, null)
    );
    renderPage(<SitesPage />);
    await settle();
    fireEvent.click(screen.getByRole('button', { name: /Generate Targeted/ }));
    await settle();
    expect(screen.queryByText(/will not be tailored/)).not.toBeInTheDocument();
  });
});

describe('Settings', () => {
  it('shows the sentence for a refused key where the model list would be', async () => {
    const sentence = 'Anthropic did not accept the API key, so its models cannot be listed. Check the key, or save it again.';
    vi.mocked(api.getApiKeyStatus).mockImplementation(async (p: string) =>
      p === 'anthropic' ? status(p, true, null) : status(p, false, null)
    );
    vi.mocked(api.getModels).mockRejectedValue({ response: { status: 502, data: { detail: sentence } } });
    renderPage(<SettingsPage />);
    await settle();
    await settle();
    expect(screen.getByText(sentence)).toBeInTheDocument();
  });

  it('says that capitals in the username become lowercase', async () => {
    vi.mocked(api.getApiKeyStatus).mockImplementation(async (p: string) => status(p, false, null));
    renderPage(<SettingsPage />);
    await settle();
    expect(screen.getByText('Capital letters become lowercase as you type.')).toBeInTheDocument();
  });
});
