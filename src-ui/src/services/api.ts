import axios, { type InternalAxiosRequestConfig } from 'axios';
import type {
  LoginRequest,
  RegisterRequest,
  PublicConfig,
  TokenResponse,
  UserResponse,
  UsernameRequest,
  UsernameResponse,
  SavedUsernameResponse,
  DocumentResponse,
  ProfileData,
  ProfileResponse,
  SynthesizeRequest,
  RefineRequest,
  RefineSiteRequest,
  RefineAcceptRequest,
  ProfileVersion,
  ProfileVersionDetail,
  JobPostingCreate,
  JobPostingUpdate,
  JobPostingResponse,
  JobPostingDraft,
  ScrapeRequest,
  ParseRequest,
  PortfolioGenerateRequest,
  TargetedGenerateRequest,
  SiteResponse,
  SiteContent,
  SiteContentResponse,
  SiteSavedResponse,
  SiteVersion,
  SiteVersionDetail,
  PreviewRequest,
  PreviewResponse,
  APIKeySaveRequest,
  APIKeySaveResponse,
  APIKeyStatusResponse,
  ModelListResponse,
  ModelSelectRequest,
  TestConnectionRequest,
  TestConnectionResponse,
} from '@/types/api';
import type {
  GeneralResumeRequest,
  TargetedResumeRequest,
  ResumeResponse,
  ResumeContent,
  ResumeContentResponse,
  ResumeVersion,
  ResumeVersionDetail,
  RefineResumeRequest,
} from '@/types/resume';
import { leftAddress } from '@/lib/sign-in-address';

const api = axios.create({
  baseURL: import.meta.env.VITE_API_URL || '',
  headers: { 'Content-Type': 'application/json' },
});

// A page speaks for one person: the one whose token was there at its first request. Signing in
// or out loads a new page, so nothing the old one still does (a batch of uploads, a late
// answer, its cached data) can reach the next person.
let pageToken: string | null | undefined;
let leaving = false;
// Set only for a sign-in or sign-out (or another person's tab), never for a refused token: then
// what the page holds is still the person's own, and what they did last must be stored as it is.
let storingStopped = false;

/** True once nothing more of this page may be stored: somebody signed out or in, here or in another tab. */
export function isStoringStopped(): boolean {
  return storingStopped;
}

/** True once this page has started to leave by itself (signing in or out, another person's tab). */
export function isLeaving(): boolean {
  return leaving;
}

function personOf(token: string): string {
  try {
    const payload = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(atob(payload)).sub ?? token;
  } catch {
    return token;
  }
}

// The same person has another token after signing in again on another tab.
function isThisPagesPerson(stored: string | null): boolean {
  if (stored === pageToken) return true;
  return !!stored && !!pageToken && personOf(stored) === personOf(pageToken);
}

// Asked in nobody's name, so a page left on the sign-in form serves whoever fills it in.
const FOR_ANYONE = ['/api/config', '/api/auth/login', '/api/auth/register'];

export function changePerson(token: string | null, refused = false) {
  leaving = true;
  if (!refused) storingStopped = true;
  let address = token ? '/app' : '/login';
  if (token) {
    localStorage.setItem('authToken', token);
  } else {
    const stored = localStorage.getItem('authToken');
    if (pageToken === undefined || isThisPagesPerson(stored)) {
      localStorage.removeItem('authToken');
    } else if (stored) {
      // Somebody else signed in on another tab since: their token stays, and this tab's
      // sign-in page must not open the app with it.
      address = leftAddress;
    }
  }
  window.location.replace(address);
}

function tokenOfThisPage(): string | null {
  const stored = localStorage.getItem('authToken');
  if (pageToken === undefined) pageToken = stored;
  if (leaving || !isThisPagesPerson(stored)) {
    // Another tab signed in or out: start again as whoever is signed in now.
    // Marked before the reload, which asks the browser's leave warning at once.
    const was = leaving;
    leaving = true;
    // A refusal that sent this page away is not a reason to stop storing; another tab's sign-in is.
    if (!isThisPagesPerson(stored)) storingStopped = true;
    if (!was) window.location.reload();
    throw new axios.CanceledError('Someone else signed in or out');
  }
  return stored;
}

// Back can bring a whole old page out of the browser's memory, with what it showed.
window.addEventListener('pageshow', (event) => {
  if (event.persisted && (leaving || !isThisPagesPerson(localStorage.getItem('authToken')))) {
    leaving = true;
    if (!isThisPagesPerson(localStorage.getItem('authToken'))) storingStopped = true;
    window.location.reload();
  }
});

api.interceptors.request.use((config) => {
  if (FOR_ANYONE.includes(config.url ?? '')) return config;
  const token = tokenOfThisPage();
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

api.interceptors.response.use(
  (response) => response,
  (error) => {
    // A wrong password is a 401 too, and its message belongs on the page that is open.
    if (error.response?.status === 401 && error.config?.url !== '/api/auth/login') {
      // This page is already leaving, for a sign-in or sign-out just made: the late refusal is
      // about a token that is gone, and must not undo that.
      if (leaving) return Promise.reject(error);
      const config = error.config as (InternalAxiosRequestConfig & { sentAgain?: boolean }) | undefined;
      const carried = String(config?.headers?.Authorization ?? '').replace(/^Bearer /, '');
      const stored = localStorage.getItem('authToken');
      if (stored && stored !== carried) {
        if (isThisPagesPerson(stored)) {
          // The same person signed in again on another tab while this request was on its way,
          // so the refusal is about the old token. A 401 means the server did nothing: once more
          // with the new one (the request interceptor puts it in), never a loop. A FormData body
          // is still whole after the first send.
          if (config && !config.sentAgain) {
            config.sentAgain = true;
            return api.request(config);
          }
        } else {
          // Another person is signed in: this page starts again as them, nothing in their name.
          leaving = true;
          storingStopped = true;
          window.location.replace('/login');
          return Promise.reject(error);
        }
      }
      if (!stored) {
        leaving = true;
        window.location.replace('/login');
      } else {
        changePerson(null, true);
      }
    }
    return Promise.reject(error);
  }
);

// Public config (no sign-in needed)
export async function getPublicConfig(): Promise<PublicConfig> {
  const res = await api.get<PublicConfig>('/api/config');
  return res.data;
}

// Auth
export async function register(data: RegisterRequest): Promise<TokenResponse> {
  const res = await api.post<TokenResponse>('/api/auth/register', data);
  return res.data;
}

export async function login(data: LoginRequest): Promise<TokenResponse> {
  const res = await api.post<TokenResponse>('/api/auth/login', data);
  return res.data;
}

export async function getMe(): Promise<UserResponse> {
  const res = await api.get<UserResponse>('/api/auth/me', { timeout: 10_000 });
  return res.data;
}

export async function getUsername(): Promise<SavedUsernameResponse> {
  const res = await api.get<SavedUsernameResponse>('/api/auth/username');
  return res.data;
}

export async function setUsername(data: UsernameRequest): Promise<UsernameResponse> {
  const res = await api.put<UsernameResponse>('/api/auth/username', data);
  return res.data;
}

// Documents
export async function getDocuments(statusFilter?: string): Promise<DocumentResponse[]> {
  const params = statusFilter ? { status_filter: statusFilter } : {};
  // A request that hangs would hold the page's polling up.
  const res = await api.get<DocumentResponse[]>('/api/documents', { params, timeout: 10_000 });
  return res.data;
}

export async function getDocument(id: string): Promise<DocumentResponse> {
  const res = await api.get<DocumentResponse>(`/api/documents/${id}`);
  return res.data;
}

export async function uploadDocuments(files: File[]): Promise<DocumentResponse[]> {
  const formData = new FormData();
  files.forEach((file) => formData.append('files', file));
  const res = await api.post<DocumentResponse[]>('/api/documents', formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
  });
  return res.data;
}

export async function deleteDocument(id: string): Promise<void> {
  await api.delete(`/api/documents/${id}`);
}

// Profile
export async function getProfile(): Promise<ProfileResponse> {
  // A reload that hangs must not hold the forms' buttons: the limit is 10 s.
  const res = await api.get<ProfileResponse>('/api/profile', { timeout: 10_000 });
  return res.data;
}

/** Starts a profile by hand with a name. 201 the profile; 409 when one exists; 422 the rules' sentences. */
export async function startProfile(name: string): Promise<ProfileResponse> {
  const res = await api.post<ProfileResponse>('/api/profile', { name }, { timeout: 20_000 });
  return res.data;
}

/** The person's photo as bytes: it needs the sign-in header, so an <img src> cannot fetch it. */
export async function getProfilePhoto(): Promise<Blob> {
  const res = await api.get<Blob>('/api/profile/photo/file', { responseType: 'blob', timeout: 20_000 });
  return res.data;
}

export type ProfileListSection =
  | 'experience'
  | 'skills'
  | 'education'
  | 'certifications'
  | 'projects'
  | 'publications'
  | 'awards'
  | 'volunteer'
  | 'languages';

// Saves one section. `base` is what the page loaded, `value` what it wants: the server refuses
// (409) when somebody changed the section in between.
export async function saveProfileSection<T>(
  section: ProfileListSection | 'basics',
  base: T,
  value: T
): Promise<ProfileResponse> {
  // 20 s: a save that is not answered by then is treated as a lost answer (safe to send again).
  const res = await api.put<ProfileResponse>(
    `/api/profile/sections/${section}`,
    { base, value },
    { timeout: 20_000 }
  );
  return res.data;
}

export async function uploadPhoto(file: File): Promise<ProfileResponse> {
  const formData = new FormData();
  formData.append('file', file);
  const res = await api.post<ProfileResponse>('/api/profile/photo', formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
  });
  return res.data;
}

export async function deletePhoto(): Promise<ProfileResponse> {
  const res = await api.delete<ProfileResponse>('/api/profile/photo');
  return res.data;
}

interface StreamWords {
  /** The sentence for a request the server refused without a usable `detail`. */
  refused: (status: number) => string;
  /** The stream ended without its last event. */
  closed: string;
  /** The request could not be made or was dropped; without it the error's own text is used. */
  lost?: string;
}

// POSTs and reads an event stream: `event:` and `data:` lines, each data a JSON object. Every
// stream ends with one of `last`; one that just stops was cut off. Returns what stops it.
function streamEvents(
  path: string,
  body: unknown,
  last: string[],
  words: StreamWords,
  onEvent: (event: string, payload: Record<string, unknown>) => void,
  onError: (error: string) => void
): () => void {
  const token = tokenOfThisPage();
  const baseUrl = import.meta.env.VITE_API_URL || '';
  const url = `${baseUrl}${path}`;

  const controller = new AbortController();

  fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
    signal: controller.signal,
  })
    .then(async (response) => {
      if (!response.ok) {
        const text = await response.text();
        let message = words.refused(response.status);
        try {
          const detail = (JSON.parse(text) as { detail?: unknown }).detail;
          if (typeof detail === 'string') message = detail;
        } catch {
          // not JSON (a proxy's error page): keep the status line
        }
        onError(message);
        return;
      }
      const reader = response.body?.getReader();
      if (!reader) {
        onError('The server sent no response.');
        return;
      }
      let finished = false;

      const decoder = new TextDecoder();
      let buffer = '';
      // Kept across reads: an event's `event:` and `data:` lines can arrive in different chunks.
      let currentEvent = '';

      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';

        for (const line of lines) {
          if (line.startsWith('event: ')) {
            currentEvent = line.slice(7).trim();
          } else if (line.startsWith('data: ') && currentEvent) {
            try {
              const payload = JSON.parse(line.slice(6));
              if (last.includes(currentEvent)) finished = true;
              onEvent(currentEvent, payload);
            } catch {
              // skip malformed data
            }
            currentEvent = '';
          }
        }
      }
      if (!finished) {
        onError(words.closed);
      }
    })
    .catch((err) => {
      if (err.name !== 'AbortError') {
        onError(words.lost ?? err.message);
      }
    });

  return () => controller.abort();
}

export function synthesizeProfile(
  data: SynthesizeRequest,
  onEvent: (event: string, payload: Record<string, unknown>) => void,
  onError: (error: string) => void
): () => void {
  return streamEvents(
    '/api/profile/synthesize',
    data,
    ['complete', 'error'],
    {
      refused: (status) => `Synthesis request failed (HTTP ${status})`,
      closed: 'The connection closed before synthesis finished. Try again.',
    },
    onEvent,
    onError
  );
}

// Asks for a proposal. Nothing is saved by it; the stream ends with `proposal` or `error`.
export function refineProfile(
  data: RefineRequest,
  onEvent: (event: string, payload: Record<string, unknown>) => void,
  onError: (error: string) => void
): () => void {
  return streamEvents(
    '/api/profile/refine',
    data,
    ['proposal', 'error'],
    {
      refused: (status) => `The request failed (HTTP ${status}). Nothing was changed.`,
      closed: 'The connection closed before the proposal came. Nothing was changed.',
      lost: 'The connection to the server was lost. Nothing was changed.',
    },
    onEvent,
    onError
  );
}

// Asks for a change to a page's text. Nothing is stored by it; the stream ends with `change` or `error`.
function refinePage(
  path: string,
  data: unknown,
  onEvent: (event: string, payload: Record<string, unknown>) => void,
  onError: (error: string) => void
): () => void {
  return streamEvents(
    path,
    data,
    ['change', 'error'],
    {
      refused: (status) => `The request failed (HTTP ${status}). Nothing was changed.`,
      closed: 'The connection closed before the answer came. Nothing was changed.',
      lost: 'The connection to the server was lost. Nothing was changed.',
    },
    onEvent,
    onError
  );
}

export function refineResume(
  id: string,
  data: RefineResumeRequest,
  onEvent: (event: string, payload: Record<string, unknown>) => void,
  onError: (error: string) => void
): () => void {
  return refinePage(`/api/resumes/${id}/refine`, data, onEvent, onError);
}

export function refineSite(
  id: string,
  data: RefineSiteRequest,
  onEvent: (event: string, payload: Record<string, unknown>) => void,
  onError: (error: string) => void
): () => void {
  return refinePage(`/api/sites/${id}/refine`, data, onEvent, onError);
}

// Stores a proposal. `base` and `sections` are what the proposal came with, as received.
export async function acceptRefinement(data: RefineAcceptRequest): Promise<ProfileResponse> {
  // 30 s: an answer that does not come by then is treated as lost (accepting again is safe).
  const res = await api.post<ProfileResponse>('/api/profile/refine/accept', data, { timeout: 30_000 });
  return res.data;
}

// Earlier versions
export async function getProfileVersions(): Promise<ProfileVersion[]> {
  const res = await api.get<ProfileVersion[]>('/api/profile/versions', { timeout: 10_000 });
  return res.data;
}

export async function getProfileVersion(id: string): Promise<ProfileVersionDetail> {
  const res = await api.get<ProfileVersionDetail>(`/api/profile/versions/${encodeURIComponent(id)}`, {
    timeout: 10_000,
  });
  return res.data;
}

// `base` is the profile the dialog compared with: the server puts the version back only when that
// is still what is stored (409 otherwise), so a change made elsewhere is never replaced unseen.
export async function putBackVersion(id: string, base: ProfileData): Promise<ProfileResponse> {
  const res = await api.post<ProfileResponse>(
    `/api/profile/versions/${encodeURIComponent(id)}/put-back`,
    { base },
    { timeout: 30_000 }
  );
  return res.data;
}

// Job Postings
export async function getJobPostings(): Promise<JobPostingResponse[]> {
  const res = await api.get<JobPostingResponse[]>('/api/job-postings');
  return res.data;
}

export async function getJobPosting(id: string): Promise<JobPostingResponse> {
  const res = await api.get<JobPostingResponse>(`/api/job-postings/${id}`);
  return res.data;
}

export async function createJobPosting(data: JobPostingCreate): Promise<JobPostingResponse> {
  const res = await api.post<JobPostingResponse>('/api/job-postings', data);
  return res.data;
}

export async function updateJobPosting(
  id: string,
  data: JobPostingUpdate
): Promise<JobPostingResponse> {
  const res = await api.put<JobPostingResponse>(`/api/job-postings/${id}`, data);
  return res.data;
}

export async function deleteJobPosting(id: string): Promise<void> {
  await api.delete(`/api/job-postings/${id}`);
}

export async function scrapeJobPosting(data: ScrapeRequest): Promise<JobPostingDraft> {
  const res = await api.post<JobPostingDraft>('/api/job-postings/from-url', data);
  return res.data;
}

export async function parseJobPosting(data: ParseRequest): Promise<JobPostingDraft> {
  const res = await api.post<JobPostingDraft>('/api/job-postings/from-text', data);
  return res.data;
}

// Sites
export async function getSites(): Promise<SiteResponse[]> {
  // A request that hangs would hold the page's polling up.
  const res = await api.get<SiteResponse[]>('/api/sites', { timeout: 10_000 });
  return res.data;
}

export async function getSite(id: string): Promise<SiteResponse> {
  const res = await api.get<SiteResponse>(`/api/sites/${id}`);
  return res.data;
}

export async function generatePortfolio(
  data: PortfolioGenerateRequest
): Promise<SiteResponse> {
  const res = await api.post<SiteResponse>('/api/sites/portfolio', data);
  return res.data;
}

export async function generateTargeted(
  data: TargetedGenerateRequest
): Promise<SiteResponse> {
  const res = await api.post<SiteResponse>('/api/sites/targeted', data);
  return res.data;
}

export async function getSiteContent(id: string): Promise<SiteContentResponse> {
  const res = await api.get<SiteContentResponse>(`/api/sites/${id}/content`);
  return res.data;
}

/** The content as one HTML document. Stores nothing. */
export async function viewSite(id: string, content: SiteContent): Promise<{ html: string }> {
  const res = await api.post<{ html: string }>(`/api/sites/${id}/view`, { content });
  return res.data;
}

/** Saves the text and publishes it. 409 has three sentences: being made, being published, changed since. */
export async function saveSiteContent(
  id: string,
  body: { revision: number; content: SiteContent; reason: 'edit' | 'chat' }
): Promise<SiteSavedResponse> {
  const res = await api.put<SiteSavedResponse>(`/api/sites/${id}/content`, body);
  return res.data;
}

export async function getSiteVersions(id: string): Promise<SiteVersion[]> {
  const res = await api.get<SiteVersion[]>(`/api/sites/${id}/versions`);
  return res.data;
}

export async function getSiteVersion(id: string, versionId: string): Promise<SiteVersionDetail> {
  const res = await api.get<SiteVersionDetail>(`/api/sites/${id}/versions/${versionId}`);
  return res.data;
}

export async function putBackSiteVersion(id: string, versionId: string, revision: number): Promise<SiteSavedResponse> {
  const res = await api.post<SiteSavedResponse>(`/api/sites/${id}/versions/${versionId}/put-back`, { revision });
  return res.data;
}

/** Writes the text of a targeted site anew; the address and the theme stay. */
export async function makeSiteAgain(
  id: string,
  document_ids: string[] | null,
  documents_seen: string[] | null
): Promise<SiteResponse> {
  const res = await api.post<SiteResponse>(`/api/sites/${id}/again`, { document_ids, documents_seen });
  return res.data;
}

export async function retrySite(id: string): Promise<SiteResponse> {
  const res = await api.post<SiteResponse>(`/api/sites/${id}/retry`);
  return res.data;
}

export async function deleteSite(id: string): Promise<void> {
  await api.delete(`/api/sites/${id}`);
}

// Preview
export async function createPreview(data: PreviewRequest): Promise<PreviewResponse> {
  const res = await api.post<PreviewResponse>('/api/preview', data);
  return res.data;
}

export async function deletePreview(previewId: string): Promise<void> {
  await api.delete(`/api/preview/${previewId}`);
}

export function getPreviewUrl(previewId: string): string {
  const baseUrl = import.meta.env.VITE_API_URL || '';
  return `${baseUrl}/api/preview/${previewId}`;
}

// Settings
export async function saveApiKey(data: APIKeySaveRequest): Promise<APIKeySaveResponse> {
  const res = await api.post<APIKeySaveResponse>('/api/settings/api-keys', data);
  return res.data;
}

export async function getApiKeyStatus(provider: string): Promise<APIKeyStatusResponse> {
  const res = await api.get<APIKeyStatusResponse>(`/api/settings/api-keys/${provider}`);
  return res.data;
}

export async function deleteApiKey(provider: string): Promise<void> {
  await api.delete(`/api/settings/api-keys/${provider}`);
}

export async function selectModel(
  provider: string,
  data: ModelSelectRequest
): Promise<void> {
  await api.put(`/api/settings/api-keys/${provider}/model`, data);
}

export async function getModels(provider: string): Promise<ModelListResponse> {
  const res = await api.get<ModelListResponse>(`/api/settings/models/${provider}`);
  return res.data;
}

export async function testConnection(
  data: TestConnectionRequest
): Promise<TestConnectionResponse> {
  const res = await api.post<TestConnectionResponse>(
    '/api/settings/test-connection',
    data
  );
  return res.data;
}

// Resumes
export async function getResumes(): Promise<ResumeResponse[]> {
  const res = await api.get<ResumeResponse[]>('/api/resumes');
  return res.data;
}

export async function getResume(id: string): Promise<ResumeResponse> {
  const res = await api.get<ResumeResponse>(`/api/resumes/${id}`);
  return res.data;
}

export async function getResumeContent(id: string): Promise<ResumeContentResponse> {
  const res = await api.get<ResumeContentResponse>(`/api/resumes/${id}/content`);
  return res.data;
}

/** The content as one HTML document, marked for editing. Stores nothing. */
export async function viewResume(id: string, content: ResumeContent): Promise<{ html: string }> {
  const res = await api.post<{ html: string }>(`/api/resumes/${id}/view`, { content });
  return res.data;
}

export async function saveResumeContent(
  id: string,
  body: { revision: number; content: ResumeContent; reason: 'edit' | 'chat' }
): Promise<ResumeContentResponse> {
  const res = await api.put<ResumeContentResponse>(`/api/resumes/${id}/content`, body);
  return res.data;
}

export async function getResumeVersions(id: string): Promise<ResumeVersion[]> {
  const res = await api.get<ResumeVersion[]>(`/api/resumes/${id}/versions`);
  return res.data;
}

export async function getResumeVersion(id: string, versionId: string): Promise<ResumeVersionDetail> {
  const res = await api.get<ResumeVersionDetail>(`/api/resumes/${id}/versions/${versionId}`);
  return res.data;
}

/** Makes an earlier text the resume's; `revision` is the one the page knows. */
export async function putBackResumeVersion(
  id: string,
  versionId: string,
  revision: number
): Promise<ResumeContentResponse> {
  const res = await api.post<ResumeContentResponse>(`/api/resumes/${id}/versions/${versionId}/put-back`, { revision });
  return res.data;
}

export async function renderResume(id: string): Promise<ResumeContentResponse> {
  const res = await api.post<ResumeContentResponse>(`/api/resumes/${id}/render`);
  return res.data;
}

export async function generateGeneralResume(
  data: GeneralResumeRequest
): Promise<ResumeResponse> {
  const res = await api.post<ResumeResponse>('/api/resumes/general', data);
  return res.data;
}

export async function generateTargetedResume(
  data: TargetedResumeRequest
): Promise<ResumeResponse> {
  const res = await api.post<ResumeResponse>('/api/resumes/targeted', data);
  return res.data;
}

export async function deleteResume(id: string): Promise<void> {
  await api.delete(`/api/resumes/${id}`);
}

export async function downloadResume(id: string): Promise<void> {
  const res = await api.get(`/api/resumes/${id}/download`, {
    responseType: 'blob',
  });
  const url = window.URL.createObjectURL(new Blob([res.data]));
  const link = document.createElement('a');
  link.href = url;
  link.download = `resume-${id}.pdf`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.URL.revokeObjectURL(url);
}
