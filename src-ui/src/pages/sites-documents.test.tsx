import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { ReactNode } from 'react';
import SitePage from '@/pages/site';
import SitesPage from '@/pages/sites';
import { DraftsProvider } from '@/contexts/drafts-context';
import { ChatsProvider } from '@/contexts/chats-context';
import { madeFromWords, offeredResumeWords } from '@/lib/made-from';
import * as api from '@/services/api';
import type { DocumentResponse, SiteResponse } from '@/types/api';
import type { ResumeResponse } from '@/types/resume';

vi.mock('@/services/api', () => ({
  getSite: vi.fn(),
  getSites: vi.fn(),
  getSiteContent: vi.fn(),
  viewSite: vi.fn(),
  makeSiteAgain: vi.fn(),
  retrySite: vi.fn(),
  generatePortfolio: vi.fn(),
  generateTargeted: vi.fn(),
  getDocuments: vi.fn(),
  getResumes: vi.fn(),
  getApiKeyStatus: vi.fn(),
  getSiteVersions: vi.fn(async () => []),
  saveSiteContent: vi.fn(),
  isLeaving: vi.fn(() => false),
  isStoringStopped: vi.fn(() => false),
}));
vi.mock('@/hooks/use-job-postings', () => ({
  useJobPostings: () => ({ data: [{ id: 'jp1', title: 'Gardener', company: 'Acme' }] }),
}));
vi.mock('@/hooks/use-profile', () => ({ useProfile: () => ({ data: null }) }));
vi.mock('@/hooks/use-profile-photo', () => ({ useProfilePhoto: () => ({ url: null, failed: false }) }));
vi.mock('@/components/ThemeGallery', () => ({ ThemeGallery: () => null }));
vi.mock('@/components/PreviewModal', () => ({ PreviewModal: () => null }));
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

const getSite = vi.mocked(api.getSite);
const getSites = vi.mocked(api.getSites);
const getContent = vi.mocked(api.getSiteContent);
const viewSite = vi.mocked(api.viewSite);
const makeAgain = vi.mocked(api.makeSiteAgain);
const generatePortfolio = vi.mocked(api.generatePortfolio);
const generateTargeted = vi.mocked(api.generateTargeted);
const getDocuments = vi.mocked(api.getDocuments);
const getResumes = vi.mocked(api.getResumes);
const getKey = vi.mocked(api.getApiKeyStatus);
const retrySite = vi.mocked(api.retrySite);

const settle = async () => {
  for (let i = 0; i < 3; i++) await act(() => new Promise((r) => setTimeout(r, 30)));
};
const HTML = '<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src \'none\'"></head><body>Hi</body></html>';
const CONTENT = { content: { experience: [] }, revision: 1, edited: false, printed: { experience: ['title'] } };

function doc(id: string, filename: string, over: Partial<DocumentResponse> = {}): DocumentResponse {
  return {
    id, filename, content_type: 'application/pdf', file_size: 10, status: 'completed', error_message: null,
    parsed_text: 'Some words', created_at: '2026-12-01T12:00:00Z', updated_at: '2026-12-01T12:00:00Z', ...over,
  };
}
const DOCS = [
  doc('d1', 'garden-notes.pdf', { created_at: '2026-11-01T12:00:00Z' }),
  doc('d2', 'orchard-cv.docx', { created_at: '2026-12-10T12:00:00Z' }),
  doc('d3', 'busy.pdf', { status: 'processing', parsed_text: null }),
];
const ch = (id: string, name: string) => ({ id, name });

function site(over: Partial<SiteResponse> = {}): SiteResponse {
  return {
    id: 's1', slug: 'mirela', type: 'portfolio', theme: 'onyx', status: 'ready', error_message: null,
    output_path: 'mirela', public_url: 'https://sites.example.com/mirela', stale: false,
    job_posting_id: null, job_posting_title: null, job_posting_company: null, has_content: true,
    tailored: null, revision: 1, edited: false, build_from: 'profile', generated_at: '2026-12-01T12:00:00Z',
    created_at: '2026-12-01T12:00:00Z', updated_at: '2026-12-01T12:00:00Z', ...over,
  };
}
const targeted = (over: Partial<SiteResponse> = {}) =>
  site({ id: 's2', type: 'targeted', slug: 'abc123', job_posting_id: 'jp1', job_posting_title: 'Gardener', job_posting_company: 'Acme', tailored: true, ...over });
function resume(over: Partial<ResumeResponse> = {}): ResumeResponse {
  return {
    id: 'r1', type: 'general', theme: 'onyx', page_target: 2, actual_pages: 2, status: 'ready',
    error_message: null, stale: false, on_portfolio: true, newest_general: true, job_posting_id: null,
    job_posting_title: null, generated_at: '2026-12-01T12:00:00Z', created_at: '2026-12-01T12:00:00Z', ...over,
  };
}

function renderAt(path: string) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <DraftsProvider personId="p1"><ChatsProvider personId="p1">
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path="/app/sites" element={<SitesPage />} />
            <Route path="/app/sites/:id" element={<SitePage />} />
          </Routes>
        </MemoryRouter>
      </ChatsProvider></DraftsProvider>
    </QueryClientProvider>
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  getDocuments.mockResolvedValue(DOCS);
  getResumes.mockResolvedValue([]);
  getKey.mockResolvedValue({ provider: 'anthropic', is_set: true, selected_model: 'm' });
  getContent.mockResolvedValue(CONTENT);
  viewSite.mockResolvedValue({ html: HTML });
  vi.mocked(api.getSiteVersions).mockResolvedValue([]);
  vi.mocked(api.isLeaving).mockReturnValue(false);
  generatePortfolio.mockResolvedValue(site({ status: 'queued' }));
  generateTargeted.mockResolvedValue(targeted({ status: 'queued' }));
  makeAgain.mockResolvedValue(targeted({ status: 'queued' }));
  sessionStorage.clear();
});

const second = () => screen.getByRole('radio', { name: 'Only these documents' });
const whole = () => screen.getByRole('radio', { name: 'My whole profile' });
const box = (name: string) => screen.getByRole('checkbox', { name: new RegExp(name) });
const dialog = () => screen.getByRole('dialog');
const press = (name: string) => within(dialog()).getByRole('button', { name });

async function openPortfolio() {
  renderAt('/app/sites');
  await settle();
  fireEvent.click(screen.getByRole('button', { name: /Regenerate Portfolio|Generate Portfolio/ }));
  await settle();
}
async function openTargeted() {
  renderAt('/app/sites');
  await settle();
  fireEvent.click(screen.getByRole('button', { name: 'Generate Targeted' }));
  await settle();
}

describe('the portfolio dialog', () => {
  it('reads the row again when it opens, and follows a choice made in another tab', async () => {
    getSites.mockResolvedValueOnce([site()]);
    getSites.mockResolvedValue([site({ documents_asked: [ch('d1', 'garden-notes.pdf')] })]);
    await openPortfolio();
    expect(box('garden-notes')).toBeChecked();
    fireEvent.click(press('Regenerate'));
    await settle();
    expect(generatePortfolio).toHaveBeenCalledWith({ theme: 'onyx', document_ids: ['d1'], documents_seen: ['d1'] });
  });

  it('never changes a choice the person has already made in the dialog', async () => {
    let late!: (rows: SiteResponse[]) => void;
    getSites.mockResolvedValueOnce([site({ documents_asked: [ch('d1', 'garden-notes.pdf')] })]);
    getSites.mockImplementationOnce(() => new Promise((resolve) => (late = resolve)));
    await openPortfolio();
    fireEvent.click(box('orchard-cv'));
    await act(async () => late([site()]));
    await settle();
    expect(box('garden-notes')).toBeChecked();
    expect(box('orchard-cv')).toBeChecked();
  });

  it('cannot be opened before the list has said what the portfolio was made from', async () => {
    getSites.mockImplementation(() => new Promise(() => {}));
    renderAt('/app/sites');
    await settle();
    expect(screen.getByRole('button', { name: 'Generate Portfolio' })).toBeDisabled();
  });

  it('starts with the whole profile and sends null', async () => {
    getSites.mockResolvedValue([site()]);
    await openPortfolio();
    expect(whole()).toBeChecked();
    fireEvent.click(press('Regenerate'));
    await settle();
    expect(generatePortfolio).toHaveBeenCalledWith({ theme: 'onyx', document_ids: null, documents_seen: null });
  });

  it('opens with the last choice, also after a save took the text back, and sends what is ticked', async () => {
    getSites.mockResolvedValue([site({ documents: null, documents_asked: [ch('d1', 'garden-notes.pdf')], edited: true })]);
    await openPortfolio();
    expect(second()).toBeChecked();
    expect(box('garden-notes')).toBeChecked();
    expect(box('orchard-cv')).not.toBeChecked();
    fireEvent.click(box('orchard-cv'));
    fireEvent.click(press('Regenerate'));
    await settle();
    expect(generatePortfolio).toHaveBeenCalledWith({ theme: 'onyx', document_ids: ['d1', 'd2'], documents_seen: ['d1'] });
  });

  it('follows the row at the second opening', async () => {
    getSites.mockResolvedValue([site({ documents_asked: [ch('d1', 'garden-notes.pdf')] })]);
    await openPortfolio();
    expect(box('garden-notes')).toBeChecked();
    // The answer of the request is the row now: it holds another choice.
    const next = site({ status: 'queued', documents_asked: [ch('d2', 'orchard-cv.docx')] });
    generatePortfolio.mockResolvedValue(next);
    getSites.mockResolvedValue([next]);
    fireEvent.click(press('Regenerate'));
    await settle();
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Regenerate Portfolio' }));
    await settle();
    expect(box('orchard-cv')).toBeChecked();
    expect(box('garden-notes')).not.toBeChecked();
  });

  it('asks the old text kept when a model wrote it and nothing was edited', async () => {
    getSites.mockResolvedValue([site({ tailored: true })]);
    await openPortfolio();
    expect(dialog()).toHaveTextContent('The old text is kept under Earlier versions.');
    expect(dialog()).not.toHaveTextContent(/changes you made/);
  });

  it('a deleted document of the last choice is a ticked row of its own and holds Regenerate', async () => {
    getSites.mockResolvedValue([site({ documents_asked: [ch('d1', 'garden-notes.pdf'), ch('d9', 'lost-letter.pdf')] })]);
    await openPortfolio();
    expect(box('lost-letter')).toBeChecked();
    expect(dialog()).toHaveTextContent('has been deleted');
    expect(dialog()).toHaveTextContent('One of the documents chosen last time has been deleted. Untick it, or choose again.');
    expect(press('Regenerate')).toBeDisabled();
    fireEvent.click(box('lost-letter'));
    expect(screen.queryByRole('checkbox', { name: /lost-letter/ })).toBeNull();
    expect(dialog()).not.toHaveTextContent('has been deleted');
    expect(press('Regenerate')).toBeEnabled();
    fireEvent.click(press('Regenerate'));
    await settle();
    expect(generatePortfolio).toHaveBeenCalledWith({ theme: 'onyx', document_ids: ['d1'], documents_seen: ['d1', 'd9'] });
  });

  it('says it in the plural, and with no document left says what it says for none', async () => {
    getDocuments.mockResolvedValue([]);
    getSites.mockResolvedValue([site({ documents_asked: [ch('d8', 'a.pdf'), ch('d9', 'b.pdf')] })]);
    await openPortfolio();
    expect(dialog()).toHaveTextContent('2 of the documents chosen last time have been deleted. Untick them, or choose again.');
    fireEvent.click(box('a.pdf'));
    fireEvent.click(box('b.pdf'));
    expect(dialog()).toHaveTextContent('You have no documents yet.');
    expect(press('Regenerate')).toBeDisabled();
  });

  it('a deleted one without a name is "A document"', async () => {
    getSites.mockResolvedValue([site({ documents_asked: [ch('d1', 'garden-notes.pdf')] })]);
    getDocuments.mockResolvedValue([doc('d2', 'orchard-cv.docx')]);
    await openPortfolio();
    expect(box('garden-notes')).toBeChecked();
    expect(press('Regenerate')).toBeDisabled();
  });

  it('with no model and a last choice: neither radio is chosen, the sentence stands, the button is off until the whole profile is chosen', async () => {
    getKey.mockResolvedValue({ provider: 'anthropic', is_set: false, selected_model: null });
    getSites.mockResolvedValue([site({ documents_asked: [ch('d1', 'garden-notes.pdf')] })]);
    await openPortfolio();
    expect(second()).toBeDisabled();
    expect(second()).not.toBeChecked();
    expect(whole()).not.toBeChecked();
    expect(dialog()).toHaveTextContent('No AI model is set up. Add a key and choose a model in Settings.');
    expect(press('Regenerate')).toBeDisabled();
    fireEvent.click(whole());
    expect(press('Regenerate')).toBeEnabled();
    fireEvent.click(press('Regenerate'));
    await settle();
    expect(generatePortfolio).toHaveBeenCalledWith({ theme: 'onyx', document_ids: null, documents_seen: ['d1'] });
  });

  it('shows a refusal inside the dialog, unticks what cannot be used, and keeps the choice', async () => {
    getSites.mockResolvedValue([site({ documents_asked: [ch('d1', 'garden-notes.pdf'), ch('d2', 'orchard-cv.docx')] })]);
    await openPortfolio();
    generatePortfolio.mockRejectedValue({ response: { status: 422, data: { detail: 'One of the documents has no text.' } } });
    getDocuments.mockResolvedValue([doc('d1', 'garden-notes.pdf'), doc('d2', 'orchard-cv.docx', { status: 'failed', parsed_text: null })]);
    fireEvent.click(press('Regenerate'));
    await settle();
    expect(within(dialog()).getByText('One of the documents has no text.')).toBeInTheDocument();
    expect(screen.getAllByText('One of the documents has no text.')).toHaveLength(1);
    expect(second()).toBeChecked();
    expect(box('garden-notes')).toBeChecked();
    expect(box('orchard-cv')).not.toBeChecked();
  });

  describe('the line about the general resume', () => {
    const chosen = [ch('d1', 'garden-notes.pdf')];
    it('says it was made from the whole profile', async () => {
      getResumes.mockResolvedValue([resume()]);
      getSites.mockResolvedValue([site({ documents_asked: chosen })]);
      await openPortfolio();
      expect(dialog()).toHaveTextContent('Visitors can still download your newest general resume from this site. It was made from your whole profile.');
      expect(within(dialog()).getByRole('link', { name: 'Resumes' })).toHaveAttribute('href', '/app/resumes');
    });
    it('names other documents', async () => {
      getResumes.mockResolvedValue([resume({ documents: [ch('d5', 'x.pdf'), ch('d6', 'y.pdf')] })]);
      getSites.mockResolvedValue([site({ documents_asked: chosen })]);
      await openPortfolio();
      expect(dialog()).toHaveTextContent('It was made from 2 other documents: x.pdf, y.pdf.');
    });
    it('says nothing for the same documents, or for the whole profile', async () => {
      getResumes.mockResolvedValue([resume({ documents: chosen })]);
      getSites.mockResolvedValue([site({ documents_asked: chosen })]);
      await openPortfolio();
      expect(dialog()).not.toHaveTextContent('Visitors can still download');
      fireEvent.click(whole());
      expect(dialog()).not.toHaveTextContent('Visitors can still download');
    });
    it('is computed by one function', () => {
      expect(offeredResumeWords(null, null)).toBeNull();
      expect(offeredResumeWords([ch('a', 'a.pdf'), ch('b', 'b.pdf')], ['b', 'a'])).toBeNull();
      expect(offeredResumeWords([ch('a', 'a.pdf'), ch('b', 'b.pdf')], ['a'])).toContain('from 2 documents: a.pdf, b.pdf.');
    });
  });
});

describe('the line about the general resume needs one', () => {
  const chosen = [ch('d1', 'garden-notes.pdf')];
  it('says nothing when there is no general resume', async () => {
    getResumes.mockResolvedValue([resume({ newest_general: false })]);
    getSites.mockResolvedValue([site({ documents_asked: chosen })]);
    await openPortfolio();
    expect(dialog()).not.toHaveTextContent('Visitors can still download');
  });
  it('says nothing when the list could not be loaded', async () => {
    getResumes.mockRejectedValue(new Error('down'));
    getSites.mockResolvedValue([site({ documents_asked: chosen })]);
    await openPortfolio();
    expect(dialog()).not.toHaveTextContent('Visitors can still download');
  });
  it('is in the dialog of the portfolio page too', async () => {
    getResumes.mockResolvedValue([resume({ documents: [ch('d5', 'x.pdf')] })]);
    getSite.mockResolvedValue(site({ stale: true, documents_asked: chosen }));
    renderAt('/app/sites/s1');
    await settle();
    fireEvent.click(screen.getByRole('button', { name: /Regenerate/ }));
    await settle();
    expect(dialog()).toHaveTextContent('It was made from 1 other document: x.pdf.');
    expect(within(dialog()).getByRole('link', { name: 'Resumes' })).toBeInTheDocument();
  });
});

describe('a page that is behind', () => {
  const other = [ch('d2', 'orchard-cv.docx')];
  const conflict = { response: { status: 409, data: { detail: 'The choice was changed since this was shown.' } } };

  it('a new portfolio sends documents_seen null; a new targeted site sends none', async () => {
    getSites.mockResolvedValue([]);
    await openPortfolio();
    fireEvent.click(press('Generate'));
    await settle();
    expect(generatePortfolio).toHaveBeenCalledWith({ theme: 'onyx', document_ids: null, documents_seen: null });
    getSites.mockResolvedValue([]);
  });

  it('the list: after a 409 with another choice on the row the dialog stays and takes it', async () => {
    const row = site({ documents_asked: [ch('d1', 'garden-notes.pdf')] });
    getSites.mockResolvedValue([row]);
    await openPortfolio();
    getSites.mockResolvedValue([site({ documents_asked: other })]);
    generatePortfolio.mockRejectedValueOnce(conflict);
    fireEvent.click(press('Regenerate'));
    await settle();
    expect(within(dialog()).getByText('The choice was changed since this was shown.')).toBeInTheDocument();
    expect(box('orchard-cv')).toBeChecked();
    expect(box('garden-notes')).not.toBeChecked();
    fireEvent.click(press('Regenerate'));
    await settle();
    expect(generatePortfolio).toHaveBeenLastCalledWith({ theme: 'onyx', document_ids: ['d2'], documents_seen: ['d2'] });
  });

  it('the list: a 409 with the same choice leaves the ticks', async () => {
    getSites.mockResolvedValue([site({ documents_asked: [ch('d1', 'garden-notes.pdf'), ch('d2', 'orchard-cv.docx')] })]);
    await openPortfolio();
    fireEvent.click(box('orchard-cv'));
    generatePortfolio.mockRejectedValueOnce(conflict);
    fireEvent.click(press('Regenerate'));
    await settle();
    expect(within(dialog()).getByText('The choice was changed since this was shown.')).toBeInTheDocument();
    expect(box('garden-notes')).toBeChecked();
    expect(box('orchard-cv')).not.toBeChecked();
  });

  it('the page with a dialog: another choice on the row is taken, the next press sends it as seen', async () => {
    getSite.mockResolvedValue(site({ stale: true, documents_asked: [ch('d1', 'garden-notes.pdf')] }));
    renderAt('/app/sites/s1');
    await settle();
    fireEvent.click(screen.getByRole('button', { name: /Regenerate/ }));
    await settle();
    getSite.mockResolvedValue(site({ stale: true, documents_asked: other }));
    generatePortfolio.mockRejectedValueOnce(conflict);
    fireEvent.click(press('Regenerate'));
    await settle();
    expect(within(dialog()).getByText('The choice was changed since this was shown.')).toBeInTheDocument();
    expect(box('orchard-cv')).toBeChecked();
    expect(box('garden-notes')).not.toBeChecked();
    fireEvent.click(press('Regenerate'));
    await settle();
    expect(generatePortfolio).toHaveBeenLastCalledWith({ theme: 'onyx', document_ids: ['d2'], documents_seen: ['d2'] });
  });

  it('the page with a dialog: a 409 with the same choice leaves the ticks', async () => {
    getSite.mockResolvedValue(targeted({ documents_asked: [ch('d1', 'garden-notes.pdf'), ch('d2', 'orchard-cv.docx')] }));
    renderAt('/app/sites/s2');
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Make again' }));
    await settle();
    fireEvent.click(box('orchard-cv'));
    makeAgain.mockRejectedValueOnce({ response: { status: 409, data: { detail: 'It is being made.' } } });
    fireEvent.click(press('Make again'));
    await settle();
    expect(within(dialog()).getByText('It is being made.')).toBeInTheDocument();
    expect(box('garden-notes')).toBeChecked();
    expect(box('orchard-cv')).not.toBeChecked();
    expect(makeAgain).toHaveBeenCalledWith('s2', ['d1'], ['d1', 'd2']);
  });

  it('the list: a 409 because the row has no choice any more keeps the ticks', async () => {
    getSites.mockResolvedValue([site({ documents_asked: [ch('d1', 'garden-notes.pdf')] })]);
    await openPortfolio();
    getSites.mockResolvedValue([site({ documents_asked: null })]);
    generatePortfolio.mockRejectedValueOnce(conflict);
    fireEvent.click(press('Regenerate'));
    await settle();
    expect(whole()).not.toBeChecked();
    expect(box('garden-notes')).toBeChecked();
    // The sentence stands beside the button, after the choice: the dialog scrolls.
    const words = within(dialog()).getByText('The choice was changed since this was shown.');
    expect(box('garden-notes').compareDocumentPosition(words) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(press('Regenerate'));
    await settle();
    expect(generatePortfolio).toHaveBeenLastCalledWith({ theme: 'onyx', document_ids: ['d1'], documents_seen: null });
  });

  it('the page with a dialog: a 409 because the row has no choice any more keeps the ticks', async () => {
    getSite.mockResolvedValue(site({ stale: true, documents_asked: [ch('d1', 'garden-notes.pdf')] }));
    renderAt('/app/sites/s1');
    await settle();
    fireEvent.click(screen.getByRole('button', { name: /Regenerate/ }));
    await settle();
    getSite.mockResolvedValue(site({ stale: true, documents_asked: null }));
    generatePortfolio.mockRejectedValueOnce(conflict);
    fireEvent.click(press('Regenerate'));
    await settle();
    expect(whole()).not.toBeChecked();
    expect(box('garden-notes')).toBeChecked();
    fireEvent.click(press('Regenerate'));
    await settle();
    expect(generatePortfolio).toHaveBeenLastCalledWith({ theme: 'onyx', document_ids: ['d1'], documents_seen: null });
  });

  it('the page without a dialog: opens it with the row\'s choice after a 409', async () => {
    getSite.mockResolvedValue(site({ stale: true }));
    renderAt('/app/sites/s1');
    await settle();
    generatePortfolio.mockRejectedValueOnce(conflict);
    // The first look (before the press) is as the page has it; the one after the refusal has another choice.
    getSite.mockResolvedValueOnce(site({ stale: true }));
    getSite.mockResolvedValue(site({ stale: true, documents_asked: other }));
    fireEvent.click(screen.getByRole('button', { name: /Regenerate/ }));
    await settle();
    expect(dialog()).toHaveTextContent('The choice was changed since this was shown.');
    expect(box('orchard-cv')).toBeChecked();
    expect(generatePortfolio).toHaveBeenCalledTimes(1);
    expect(generatePortfolio).toHaveBeenCalledWith({ theme: 'onyx', document_ids: null, documents_seen: null });
  });

  it('the page without a dialog: a 409 with the same choice shows the sentence and opens nothing', async () => {
    getSite.mockResolvedValue(site({ stale: true }));
    renderAt('/app/sites/s1');
    await settle();
    generatePortfolio.mockRejectedValueOnce({ response: { status: 409, data: { detail: 'It is being made.' } } });
    fireEvent.click(screen.getByRole('button', { name: /Regenerate/ }));
    await settle();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByText('It is being made.')).toBeInTheDocument();
  });
});

describe('the targeted dialog', () => {
  it('starts with the whole profile at each opening and sends what is ticked', async () => {
    getSites.mockResolvedValue([]);
    await openTargeted();
    expect(whole()).toBeChecked();
    fireEvent.change(within(dialog()).getByLabelText('pick'), { target: { value: 'jp1' } });
    fireEvent.click(second());
    fireEvent.click(box('orchard-cv'));
    fireEvent.click(press('Generate'));
    await settle();
    expect(generateTargeted).toHaveBeenCalledWith({ job_posting_id: 'jp1', theme: 'onyx', document_ids: ['d2'] });
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Generate Targeted' }));
    await settle();
    expect(whole()).toBeChecked();
  });

  it('sends null for the whole profile', async () => {
    getSites.mockResolvedValue([]);
    await openTargeted();
    fireEvent.change(within(dialog()).getByLabelText('pick'), { target: { value: 'jp1' } });
    fireEvent.click(press('Generate'));
    await settle();
    expect(generateTargeted).toHaveBeenCalledWith({ job_posting_id: 'jp1', theme: 'onyx', document_ids: null });
  });

  it('keeps its own warning for the whole profile and greys the choice with no model', async () => {
    getKey.mockResolvedValue({ provider: 'anthropic', is_set: false, selected_model: null });
    getSites.mockResolvedValue([]);
    await openTargeted();
    expect(dialog()).toHaveTextContent('this site will not be tailored to the posting');
    expect(second()).toBeDisabled();
    expect(dialog()).toHaveTextContent('No AI model is set up. Add a key');
  });

  it('shows a refusal inside the dialog', async () => {
    getSites.mockResolvedValue([]);
    await openTargeted();
    generateTargeted.mockRejectedValue({ response: { status: 400, data: { detail: 'No AI model is set up. Add a key and choose a model in Settings.' } } });
    fireEvent.change(within(dialog()).getByLabelText('pick'), { target: { value: 'jp1' } });
    fireEvent.click(second());
    fireEvent.click(box('orchard-cv'));
    fireEvent.click(press('Generate'));
    await settle();
    expect(within(dialog()).getAllByText(/No AI model is set up/).length).toBeGreaterThan(0);
    expect(box('orchard-cv')).toBeChecked();
  });
});

describe('the list', () => {
  it('says what a row is made from, with the names as title, and Reading your documents', async () => {
    getSites.mockResolvedValue([
      site({ id: 'a', documents: [ch('d1', 'garden-notes.pdf'), ch('d2', 'orchard-cv.docx')] }),
      targeted({ id: 'b', status: 'generating', step: 'reading', documents: [ch('d1', 'garden-notes.pdf')] }),
      targeted({ id: 'c', status: 'failed', error_message: 'It failed.', documents: [ch('d1', 'garden-notes.pdf')] }),
      targeted({ id: 'd', slug: 'zzz', documents: null }),
    ]);
    renderAt('/app/sites');
    await settle();
    const made = screen.getByText('Made from 2 documents');
    expect(made).toHaveAttribute('title', 'garden-notes.pdf, orchard-cv.docx');
    expect(screen.getByText('Being made from 1 document')).toBeInTheDocument();
    expect(screen.getByText('Reading your documents')).toBeInTheDocument();
    expect(screen.getByText('Making it from 1 document failed.')).toBeInTheDocument();
    expect(screen.getAllByText(/documents?$/)).toHaveLength(3);
  });

  it('an answer without the new fields shows everything as today', async () => {
    getSites.mockResolvedValue([site()]);
    renderAt('/app/sites');
    await settle();
    expect(screen.queryByText(/Made from/)).toBeNull();
    expect(screen.queryByText(/Reading your documents/)).toBeNull();
  });

  it('says the empty page truthfully', async () => {
    getSites.mockResolvedValue([]);
    renderAt('/app/sites');
    await settle();
    expect(screen.getByText('Start with your portfolio — it uses your full profile, or only documents you choose.')).toBeInTheDocument();
  });

  it('words for each state', () => {
    const d = [ch('a', 'a.pdf'), ch('b', 'b.pdf')];
    expect(madeFromWords(d, 'queued', 'profile')).toBe('Being made from 2 documents');
    expect(madeFromWords(d, 'generating', 'profile')).toBe('Being made from 2 documents');
    expect(madeFromWords(d, 'failed', 'profile')).toBe('Making it from 2 documents failed.');
    expect(madeFromWords(d, 'generating', 'content')).toBe('Made from 2 documents');
    expect(madeFromWords(d, 'failed', 'content')).toBe('Made from 2 documents');
    expect(madeFromWords(d, 'ready', 'profile')).toBe('Made from 2 documents');
    expect(madeFromWords(null, 'ready', 'profile')).toBeNull();
    expect(madeFromWords(d, 'tailoring')).toBe('Being made from 2 documents');
  });

  it('the Retry question follows the documents on the row', async () => {
    getSites.mockResolvedValue([site({ status: 'failed', edited: true, documents: [ch('d1', 'a.pdf'), ch('d2', 'b.pdf')] })]);
    retrySite.mockResolvedValue(site({ status: 'queued' }));
    renderAt('/app/sites');
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Retry generation' }));
    await settle();
    expect(dialog()).toHaveTextContent('Its text is written anew from the 2 documents you chose.');
  });
});

describe('the site page', () => {
  it('shows what it is made from and what was left out', async () => {
    getSite.mockResolvedValue(site({ documents: [ch('d1', 'garden-notes.pdf')], left_out: [{ section: 'experience', label: 'Gardener at Acme' }] }));
    renderAt('/app/sites/s1');
    await settle();
    expect(screen.getByText('Made from 1 document: garden-notes.pdf')).toBeInTheDocument();
    expect(screen.getByText(/Left out: 1 entry of your profile/)).toBeInTheDocument();
    expect(screen.getByText(/This site does not use them/)).toBeInTheDocument();
  });

  it('shows no Left out while it is made, and Reading your documents', async () => {
    getSite.mockResolvedValue(site({ status: 'generating', step: 'reading', documents: [ch('d1', 'garden-notes.pdf')], left_out: [{ section: 'skills', label: 'Go' }] }));
    renderAt('/app/sites/s1');
    await settle();
    expect(screen.getByText('Being made from 1 document: garden-notes.pdf')).toBeInTheDocument();
    expect(screen.getByText(/Reading your documents\./)).toBeInTheDocument();
    expect(screen.queryByText(/Left out/)).toBeNull();
  });

  it('a failed making says so and shows no Left out; its sentence follows the choice', async () => {
    getSite.mockResolvedValue(site({ status: 'failed', error_message: 'The model said no.', edited: true, documents: [ch('d1', 'a.pdf'), ch('d2', 'b.pdf')], left_out: [{ section: 'skills', label: 'Go' }] }));
    renderAt('/app/sites/s1');
    await settle();
    expect(screen.getByText('Making it from 2 documents failed: a.pdf, b.pdf')).toBeInTheDocument();
    expect(screen.queryByText(/Left out/)).toBeNull();
    expect(screen.getByText(/written anew from the 2 documents you chose\./)).toBeInTheDocument();
  });

  it('a text being published, or whose publishing failed, is "Made from"', async () => {
    getSite.mockResolvedValue(site({ status: 'generating', build_from: 'content', documents: [ch('d1', 'a.pdf')], left_out: [] }));
    renderAt('/app/sites/s1');
    await settle();
    expect(screen.getByText('Made from 1 document: a.pdf')).toBeInTheDocument();
    expect(screen.getByText(/cover every entry/)).toBeInTheDocument();
  });

  it('an answer without the new fields shows nothing new', async () => {
    getSite.mockResolvedValue(site({ stale: true }));
    renderAt('/app/sites/s1');
    await settle();
    expect(screen.queryByText(/Made from/)).toBeNull();
    expect(screen.queryByText(/Left out/)).toBeNull();
  });

  it('Regenerate with a choice on the row opens the dialog and never sends at once', async () => {
    getSite.mockResolvedValue(site({ stale: true, documents_asked: [ch('d1', 'garden-notes.pdf')] }));
    renderAt('/app/sites/s1');
    await settle();
    fireEvent.click(screen.getByRole('button', { name: /Regenerate/ }));
    await settle();
    expect(generatePortfolio).not.toHaveBeenCalled();
    expect(dialog()).toHaveTextContent('Its text is written anew from the documents you tick, with your name, your contact details and the corrections in your profile.');
    expect(box('garden-notes')).toBeChecked();
    fireEvent.click(box('orchard-cv'));
    fireEvent.click(press('Regenerate'));
    await settle();
    expect(generatePortfolio).toHaveBeenCalledWith({ theme: 'onyx', document_ids: ['d1', 'd2'], documents_seen: ['d1'] });
  });

  it('Regenerate without a dialog reads the row first: a choice made in another tab opens the dialog', async () => {
    getSite.mockResolvedValueOnce(site({ stale: true }));
    getSite.mockResolvedValue(site({ stale: true, documents: [ch('d1', 'garden-notes.pdf')], documents_asked: [ch('d1', 'garden-notes.pdf')] }));
    renderAt('/app/sites/s1');
    await settle();
    fireEvent.click(screen.getByRole('button', { name: /Regenerate/ }));
    await settle();
    expect(generatePortfolio).not.toHaveBeenCalled();
    expect(box('garden-notes')).toBeChecked();
  });

  it('Regenerate without a dialog sends nothing when the row cannot be read again', async () => {
    getSite.mockResolvedValueOnce(site({ stale: true }));
    getSite.mockRejectedValue(new Error('Network Error'));
    renderAt('/app/sites/s1');
    await settle();
    fireEvent.click(screen.getByRole('button', { name: /Regenerate/ }));
    await settle();
    expect(generatePortfolio).not.toHaveBeenCalled();
    expect(screen.getByText('This could not be done. Nothing was changed.')).toBeInTheDocument();
  });

  it('the dialog sends null for the whole profile and says the model\'s old text is kept', async () => {
    getSite.mockResolvedValue(site({ stale: true, tailored: true, documents_asked: [ch('d1', 'garden-notes.pdf')] }));
    renderAt('/app/sites/s1');
    await settle();
    fireEvent.click(screen.getByRole('button', { name: /Regenerate/ }));
    await settle();
    expect(dialog()).toHaveTextContent('The old text is kept under Earlier versions.');
    fireEvent.click(whole());
    expect(dialog()).toHaveTextContent('Its text is written anew from your profile as it is now.');
    fireEvent.click(press('Regenerate'));
    await settle();
    expect(generatePortfolio).toHaveBeenCalledWith({ theme: 'onyx', document_ids: null, documents_seen: ['d1'] });
  });

  it('Make again sends what is ticked, and null for the whole profile', async () => {
    getSite.mockResolvedValue(targeted({ documents_asked: [ch('d2', 'orchard-cv.docx')] }));
    renderAt('/app/sites/s2');
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Make again' }));
    await settle();
    expect(makeAgain).not.toHaveBeenCalled();
    expect(box('orchard-cv')).toBeChecked();
    fireEvent.click(press('Make again'));
    await settle();
    expect(makeAgain).toHaveBeenCalledWith('s2', ['d2'], ['d2']);
  });

  it('Make again without a choice starts with the whole profile', async () => {
    getSite.mockResolvedValue(targeted());
    renderAt('/app/sites/s2');
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Make again' }));
    expect(whole()).toBeChecked();
    fireEvent.click(second());
    await settle();
    fireEvent.click(box('garden-notes'));
    fireEvent.click(press('Make again'));
    await settle();
    expect(makeAgain).toHaveBeenCalledWith('s2', ['d1'], null);
  });

  it('a refusal stays in the dialog with the choice kept', async () => {
    getSite.mockResolvedValue(targeted({ documents_asked: [ch('d1', 'garden-notes.pdf'), ch('d2', 'orchard-cv.docx')] }));
    renderAt('/app/sites/s2');
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Make again' }));
    await settle();
    makeAgain.mockRejectedValue({ response: { status: 422, data: { detail: 'A chosen document has no text.' } } });
    getDocuments.mockResolvedValue([doc('d1', 'garden-notes.pdf'), doc('d2', 'orchard-cv.docx', { parsed_text: ' ' })]);
    fireEvent.click(press('Make again'));
    await settle();
    expect(within(dialog()).getByText('A chosen document has no text.')).toBeInTheDocument();
    expect(box('garden-notes')).toBeChecked();
    expect(box('orchard-cv')).not.toBeChecked();
  });

  it('with no model and a last choice, Make again is off until the whole profile is chosen', async () => {
    getKey.mockResolvedValue({ provider: 'anthropic', is_set: false, selected_model: null });
    getSite.mockResolvedValue(targeted({ documents_asked: [ch('d1', 'garden-notes.pdf')] }));
    renderAt('/app/sites/s2');
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Make again' }));
    await settle();
    expect(press('Make again')).toBeDisabled();
    expect(whole()).not.toBeChecked();
    fireEvent.click(whole());
    expect(press('Make again')).toBeEnabled();
  });

  it('a deleted document of the last choice holds Make again', async () => {
    getSite.mockResolvedValue(targeted({ documents_asked: [ch('d7', 'lost.pdf')] }));
    renderAt('/app/sites/s2');
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Make again' }));
    await settle();
    expect(box('lost.pdf')).toBeChecked();
    expect(press('Make again')).toBeDisabled();
  });

  it('the page for a site without text opens the same dialog', async () => {
    getSite.mockResolvedValue(site({ has_content: false, documents_asked: [ch('d1', 'garden-notes.pdf')] }));
    renderAt('/app/sites/s1');
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Regenerate' }));
    await settle();
    expect(generatePortfolio).not.toHaveBeenCalled();
    expect(box('garden-notes')).toBeChecked();
  });
});
