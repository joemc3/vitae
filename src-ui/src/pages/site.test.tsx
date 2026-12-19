import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import SitePage from '@/pages/site';
import SitesPage from '@/pages/sites';
import { DraftsProvider } from '@/contexts/drafts-context';
import { ChatsProvider } from '@/contexts/chats-context';
import * as api from '@/services/api';
import type { SiteResponse } from '@/types/api';

vi.mock('@/services/api', () => ({
  getSite: vi.fn(),
  getSites: vi.fn(),
  getSiteContent: vi.fn(),
  viewSite: vi.fn(),
  makeSiteAgain: vi.fn(),
  retrySite: vi.fn(),
  generatePortfolio: vi.fn(),
  getProfilePhoto: vi.fn(),
  getSiteVersions: vi.fn(async () => []),
  saveSiteContent: vi.fn(),
  isLeaving: vi.fn(() => false),
  isStoringStopped: vi.fn(() => false),
}));
vi.mock('@/hooks/use-job-postings', () => ({ useJobPostings: () => ({ data: [] }) }));
vi.mock('@/hooks/use-resumes', () => ({ useResumes: () => ({ data: [] }) }));
vi.mock('@/components/ThemeGallery', () => ({ ThemeGallery: () => null }));
vi.mock('@/components/PreviewModal', () => ({ PreviewModal: () => null }));
const noModel = vi.hoisted(() => ({ value: false }));
vi.mock('@/hooks/use-settings', () => ({ useNoModel: () => noModel.value, useApiKeyStatuses: () => ({ data: [] }) }));
const profile = vi.hoisted(() => ({ value: null as unknown }));
vi.mock('@/hooks/use-profile', () => ({ useProfile: () => ({ data: profile.value }) }));
const photoUrl = vi.hoisted(() => ({ value: null as string | null }));
vi.mock('@/hooks/use-profile-photo', () => ({ useProfilePhoto: () => ({ url: photoUrl.value, failed: false }) }));

const getSite = vi.mocked(api.getSite);
const getSites = vi.mocked(api.getSites);
const getContent = vi.mocked(api.getSiteContent);
const viewSite = vi.mocked(api.viewSite);
const makeAgain = vi.mocked(api.makeSiteAgain);
const retrySite = vi.mocked(api.retrySite);
const generatePortfolio = vi.mocked(api.generatePortfolio);

const settle = async () => {
  for (let i = 0; i < 3; i++) await act(() => new Promise((r) => setTimeout(r, 30)));
};
const CSP = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'">';
const HTML = `<!doctype html><html><head>${CSP}</head><body><img data-photo src="data:image/gif;base64,R0lGODlhAQABAAAAACw="></body></html>`;
const CONTENT = { content: { experience: [] }, revision: 1, edited: false, printed: { experience: ['title', 'company'] } };

function site(over: Partial<SiteResponse> = {}): SiteResponse {
  return {
    id: 's1', slug: 'perrin', type: 'portfolio', theme: 'onyx', status: 'ready', error_message: null,
    output_path: 'perrin', public_url: 'https://sites.example.com/perrin', stale: false,
    job_posting_id: null, job_posting_title: null, job_posting_company: null, has_content: true,
    tailored: null, revision: 1, edited: false, build_from: 'profile', generated_at: '2026-12-01T12:00:00Z', created_at: '2026-12-01T12:00:00Z',
    updated_at: '2026-12-01T12:00:00Z', ...over,
  };
}
const targeted = (over: Partial<SiteResponse> = {}) =>
  site({
    id: 's2', type: 'targeted', slug: 'abc123', job_posting_id: 'j1', job_posting_title: 'Staff Engineer',
    job_posting_company: 'Acme', tailored: true, ...over,
  });

function renderAt(path = '/app/sites/s1') {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <DraftsProvider personId="p1">
        <ChatsProvider personId="p1">
          <MemoryRouter initialEntries={[path]}>
            <Routes>
              <Route path="/app/sites" element={<SitesPage />} />
              <Route path="/app/sites/:id" element={<SitePage />} />
            </Routes>
          </MemoryRouter>
        </ChatsProvider>
      </DraftsProvider>
    </QueryClientProvider>
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  noModel.value = false;
  profile.value = null;
  photoUrl.value = null;
  getContent.mockResolvedValue(CONTENT);
  vi.mocked(api.getSiteVersions).mockResolvedValue([]);
  viewSite.mockResolvedValue({ html: HTML });
  getSites.mockResolvedValue([]);
});

const iframe = () => document.querySelector('iframe');
const frame = () => iframe() as HTMLIFrameElement;

describe('Open in the Sites list', () => {
  it('is on a finished row with text, and on a ready one without, and nowhere else', async () => {
    getSites.mockResolvedValue([
      site({ id: 'a' }),
      site({ id: 'b', has_content: false }),
      site({ id: 'c', status: 'generating' }),
      site({ id: 'd', status: 'failed', has_content: false }),
      site({ id: 'e', status: 'failed' }),
    ]);
    renderAt('/app/sites');
    await settle();
    const links = screen.getAllByRole('link', { name: 'Open site' }).map((l) => l.getAttribute('href'));
    expect(links).toEqual(['/app/sites/a', '/app/sites/b', '/app/sites/e']);
  });

  it('shows the posting title under a targeted site', async () => {
    getSites.mockResolvedValue([targeted()]);
    renderAt('/app/sites');
    await settle();
    expect(screen.getByText('Staff Engineer')).toBeInTheDocument();
  });
});

describe('Site page', () => {
  it('shows a ready portfolio in its frame, with the line, Visit and the way back', async () => {
    getSite.mockResolvedValue(site());
    renderAt();
    await settle();
    expect(screen.getByRole('heading', { name: 'Portfolio' })).toBeInTheDocument();
    expect(screen.getByText((_, el) => el?.tagName === 'P' && el.textContent === 'onyx theme · made Dec 1, 2026')).toBeInTheDocument();
    expect(frame()).toHaveAttribute('srcdoc', HTML);
    expect(viewSite).toHaveBeenCalledWith('s1', CONTENT.content);
    expect(screen.getByRole('link', { name: /Visit/ })).toHaveAttribute('href', 'https://sites.example.com/perrin');
    expect(screen.getByRole('link', { name: /Sites/ })).toHaveAttribute('href', '/app/sites');
    expect(screen.queryByRole('button', { name: 'Make again' })).toBeNull();
  });

  it('names a targeted site by its posting and company, and says when it is not tailored', async () => {
    getSite.mockResolvedValue(targeted({ tailored: false }));
    renderAt('/app/sites/s2');
    await settle();
    expect(screen.getByRole('heading', { name: 'Staff Engineer' })).toBeInTheDocument();
    expect(screen.getByText((_, el) => el?.tagName === 'P' && el.textContent === 'onyx theme · made Dec 1, 2026 · Acme')).toBeInTheDocument();
    expect(screen.getByText(/Not tailored to the posting/)).toBeInTheDocument();
  });

  it('calls it Targeted site when the posting is gone', async () => {
    getSite.mockResolvedValue(targeted({ job_posting_title: null }));
    renderAt('/app/sites/s2');
    await settle();
    expect(screen.getByRole('heading', { name: 'Targeted site' })).toBeInTheDocument();
  });

  it('says an out-of-date portfolio is, with Regenerate and no question while nothing was edited', async () => {
    getSite.mockResolvedValue(site({ stale: true }));
    generatePortfolio.mockResolvedValue(site({ stale: true, status: 'queued' }));
    renderAt();
    await settle();
    expect(screen.getByText(/Profile updated since last generation/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Regenerate/ }));
    await settle();
    expect(generatePortfolio).toHaveBeenCalledWith({ theme: 'onyx', document_ids: null, documents_seen: null });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('asks first when an out-of-date portfolio was edited', async () => {
    getSite.mockResolvedValue(site({ stale: true, edited: true }));
    renderAt();
    await settle();
    fireEvent.click(screen.getByRole('button', { name: /Regenerate/ }));
    expect(screen.getByRole('dialog')).toHaveTextContent('The changes you made on this page are replaced. The old text is kept under Earlier versions.');
    expect(generatePortfolio).not.toHaveBeenCalled();
  });

  it('while it is being made says so and opens by itself with the new text', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      getSite.mockResolvedValueOnce(targeted({ status: 'queued', generated_at: '2026-12-01T12:00:00Z' }));
      getSite.mockResolvedValue(targeted({ generated_at: '2026-12-02T12:00:00Z', updated_at: '2026-12-02T12:00:00Z' }));
      getContent.mockResolvedValue({ ...CONTENT, content: { experience: [{ company: 'New' }] } });
      renderAt('/app/sites/s2');
      await settle();
      expect(screen.getByText(/Making this site\. This page opens by itself when it is ready\./)).toBeInTheDocument();
      expect(getContent).not.toHaveBeenCalled();
      // Visitors still see the page made before.
      expect(screen.getByRole('link', { name: /Visit/ })).toBeInTheDocument();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3100);
      });
      await settle();
      expect(getContent).toHaveBeenCalledTimes(1);
      expect(viewSite).toHaveBeenCalledWith('s2', { experience: [{ company: 'New' }] });
      expect(frame()).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows a failure with Retry, and the old page under it when there is one', async () => {
    getSite.mockResolvedValue(site({ status: 'failed', error_message: 'The build failed.' }));
    retrySite.mockResolvedValue(site({ status: 'queued' }));
    renderAt();
    await settle();
    expect(screen.getByText('The build failed.')).toBeInTheDocument();
    expect(screen.getByText('Visitors still see the last page that was made. This is its text; if you chose another theme since, it is shown in that one. You can also change the text here and publish it.')).toBeInTheDocument();
    expect(frame()).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Visit/ })).toBeInTheDocument();
    getSite.mockResolvedValue(site({ status: 'queued' }));
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await settle();
    expect(retrySite).toHaveBeenCalledWith('s1');
    expect(screen.getByText(/Making this site/)).toBeInTheDocument();
  });

  it('a site that never succeeded has no Visit and no page', async () => {
    getSite.mockResolvedValue(site({ status: 'failed', has_content: false, generated_at: null, error_message: 'No.' }));
    renderAt();
    await settle();
    expect(screen.queryByRole('link', { name: /Visit/ })).toBeNull();
    expect(iframe()).toBeNull();
    expect(screen.queryByText(/last page that was made/)).toBeNull();
  });

  it('a portfolio made before its text was kept says what to do, and Regenerate uses its theme', async () => {
    getSite.mockResolvedValue(site({ has_content: false, theme: 'aurora' }));
    generatePortfolio.mockResolvedValue(site({ status: 'queued', theme: 'aurora' }));
    renderAt();
    await settle();
    expect(screen.getByText('This site was made before its text was kept. Regenerate it once to open it here.')).toBeInTheDocument();
    expect(getContent).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Regenerate' }));
    await settle();
    expect(generatePortfolio).toHaveBeenCalledWith({ theme: 'aurora', document_ids: null, documents_seen: null });
  });

  it('a targeted site made before its text was kept says what to do, after a question', async () => {
    getSite.mockResolvedValue(targeted({ has_content: false }));
    makeAgain.mockResolvedValue(targeted({ status: 'queued' }));
    renderAt('/app/sites/s2');
    await settle();
    expect(screen.getByText(/Make it again to open it here\. Its text will be written anew\./)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Make again' }));
    expect(makeAgain).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Make again' }));
    await settle();
    expect(makeAgain).toHaveBeenCalledWith('s2', null, null);
  });
});

describe('Make again', () => {
  it('asks first, says nothing of a model or of changes when there is nothing to say, and then follows the site', async () => {
    getSite.mockResolvedValue(targeted());
    makeAgain.mockResolvedValue(targeted({ status: 'queued' }));
    renderAt('/app/sites/s2');
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Make again' }));
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent('Make this site again?');
    expect(dialog).toHaveTextContent('Its text is written anew from your profile as it is now. The address stays the same, and visitors see the present page until the new one is ready.');
    expect(dialog).not.toHaveTextContent(/No AI model/);
    expect(dialog).not.toHaveTextContent(/changes you made/);
    expect(makeAgain).not.toHaveBeenCalled();
    getSite.mockResolvedValue(targeted({ status: 'queued' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Make again' }));
    await settle();
    expect(makeAgain).toHaveBeenCalledWith('s2', null, null);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByText(/Making this site/)).toBeInTheDocument();
  });

  it('Cancel changes nothing', async () => {
    getSite.mockResolvedValue(targeted());
    renderAt('/app/sites/s2');
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Make again' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await settle();
    expect(makeAgain).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('adds the sentence for no model, and for changes made on the page', async () => {
    noModel.value = true;
    getSite.mockResolvedValue(targeted({ edited: true }));
    renderAt('/app/sites/s2');
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Make again' }));
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent(/No AI model is set up/);
    expect(dialog).toHaveTextContent('The changes you made on this page are replaced.');
  });

  it('shows the server sentence when it refuses, and stays open', async () => {
    getSite.mockResolvedValue(targeted());
    makeAgain.mockRejectedValue({ response: { status: 409, data: { detail: 'Its posting is gone.' } } });
    renderAt('/app/sites/s2');
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Make again' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Make again' }));
    await settle();
    expect(within(screen.getByRole('dialog')).getByText('Its posting is gone.')).toBeInTheDocument();
  });
});

describe('When something cannot be loaded', () => {
  it('a text that fails has the sentence and Try again, the line and Visit stay', async () => {
    getSite.mockResolvedValue(site());
    getContent.mockRejectedValueOnce({ response: { status: 503, data: { detail: 'Try in a moment.' } } });
    renderAt();
    await settle();
    expect(screen.getByText('Try in a moment.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Visit/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await settle();
    expect(frame()).toBeInTheDocument();
  });

  it('a text that is refused says why', async () => {
    getSite.mockResolvedValue(site());
    viewSite.mockRejectedValueOnce({ response: { status: 422, data: { detail: [{ loc: [], msg: 'The content is too long.' }] } } });
    renderAt();
    await settle();
    expect(screen.getByText('The content is too long.')).toBeInTheDocument();
  });

  it('an address that is no site at all gets a plain sentence', async () => {
    getSite.mockRejectedValue({ response: { status: 422, data: { detail: [{ type: 'uuid_parsing', loc: ['path', 'site_id'], msg: 'Input should be a valid UUID' }] } } });
    renderAt();
    await settle();
    expect(screen.getByText('This site could not be loaded.')).toBeInTheDocument();
  });

  it('a page that cannot be drawn has the sentence and Try again', async () => {
    getSite.mockResolvedValue(site());
    viewSite.mockRejectedValueOnce({ response: { status: 503, data: { detail: 'The page could not be drawn.' } } });
    renderAt();
    await settle();
    expect(screen.getByText('The page could not be drawn.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await settle();
    expect(viewSite).toHaveBeenCalledTimes(2);
    expect(frame()).toBeInTheDocument();
  });

  it('a site that is gone has the sentence and the way back', async () => {
    getSite.mockRejectedValue({ response: { status: 404, data: { detail: 'Site not found' } } });
    renderAt();
    await settle();
    expect(screen.getByText('Site not found')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Sites/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('shows no document that does not begin with the policy', async () => {
    getSite.mockResolvedValue(site());
    viewSite.mockResolvedValue({ html: '<html><head></head><body>x</body></html>' });
    renderAt();
    await settle();
    expect(screen.getByText('This page cannot be shown.')).toBeInTheDocument();
    expect(iframe()).toBeNull();
  });
});

describe('The photo', () => {
  const put = (url: string | null) => {
    photoUrl.value = url;
    profile.value = { id: 'p1', photo_path: url ? 'x.jpg' : null };
  };
  const load = () => {
    const f = frame();
    const doc = f.contentDocument!;
    doc.open();
    doc.write(HTML);
    doc.close();
    doc.documentElement.getBoundingClientRect = () => ({ height: 800 }) as DOMRect;
    fireEvent.load(f);
    return doc;
  };

  it('is put into the page', async () => {
    put('blob:photo');
    getSite.mockResolvedValue(site());
    renderAt();
    await settle();
    expect(load().querySelector('img[data-photo]')).toHaveAttribute('src', 'blob:photo');
  });

  it('is absent: the transparent picture stays', async () => {
    put(null);
    getSite.mockResolvedValue(site());
    renderAt();
    await settle();
    expect(load().querySelector('img[data-photo]')!.getAttribute('src')).toMatch(/^data:image\/gif/);
  });
});
