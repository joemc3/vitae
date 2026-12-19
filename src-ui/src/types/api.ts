import type { ChosenDocument, LeftOutEntry } from '@/types/resume';
// Auth
export interface LoginRequest {
  email: string;
  password: string;
}

export interface RegisterRequest {
  email: string;
  password: string;
}

export interface PublicConfig {
  registration_enabled: boolean;
  /** Document types the upload accepts, as extensions (".pdf", ".txt", ...). */
  upload_extensions: string[];
  /** Largest document the upload accepts, in MB. */
  max_upload_size_mb: number;
}

export interface TokenResponse {
  access_token: string;
  token_type: string;
}

export interface UserResponse {
  id: string;
  email: string;
}

export interface UsernameRequest {
  username: string;
}

export interface UsernameResponse {
  username: string;
}

// GET /api/auth/username: null while none is set.
export interface SavedUsernameResponse {
  username: string | null;
}

// Documents
export interface DocumentResponse {
  id: string;
  filename: string;
  content_type: string;
  file_size: number;
  status: string;
  error_message: string | null;
  parsed_text: string | null;
  created_at: string;
  updated_at: string;
}

// Profile
export interface Basics {
  name?: string | null;
  title?: string | null;
  email?: string | null;
  phone?: string | null;
  location?: string | null;
  linkedin?: string | null;
  website?: string | null;
  summary?: string | null;
}

export interface Skill {
  category?: string | null;
  items?: string[] | null;
}

export interface Experience {
  company?: string | null;
  title?: string | null;
  start_date?: string | null;
  end_date?: string | null;
  current?: boolean | null;
  description?: string | null;
  highlights?: string[] | null;
  /** Set by hand on the Profile page. Entries with the same value are one company. Never shown. */
  employer_group?: string | null;
}

export interface Education {
  institution?: string | null;
  degree?: string | null;
  field?: string | null;
  start_date?: string | null;
  end_date?: string | null;
  notes?: string | null;
}

export interface Certification {
  name?: string | null;
  issuer?: string | null;
  date_obtained?: string | null;
  expiration?: string | null;
  credential_id?: string | null;
}

export interface Project {
  name?: string | null;
  description?: string | null;
  role?: string | null;
  technologies?: string[] | null;
  outcomes?: string[] | null;
}

export interface Publication {
  title?: string | null;
  venue?: string | null;
  date?: string | null;
  url?: string | null;
}

export interface Award {
  title?: string | null;
  issuer?: string | null;
  date?: string | null;
  description?: string | null;
}

export interface Volunteer {
  organization?: string | null;
  role?: string | null;
  start_date?: string | null;
  end_date?: string | null;
  description?: string | null;
}

export interface LanguageSkill {
  language?: string | null;
  proficiency?: string | null;
}

export interface ProfileData {
  basics?: Basics | null;
  skills?: Skill[] | null;
  experience?: Experience[] | null;
  education?: Education[] | null;
  certifications?: Certification[] | null;
  projects?: Project[] | null;
  publications?: Publication[] | null;
  awards?: Award[] | null;
  volunteer?: Volunteer[] | null;
  languages?: LanguageSkill[] | null;
}

export interface ProfileResponse {
  id: string;
  data: ProfileData;
  /**
   * Indexes into data.experience: companies in the order to show, positions inside a company in
   * the order to show. Missing from an older API.
   */
  experience_groups?: number[][];
  guidance: string | null;
  generated_at: string | null;
  created_at: string;
  updated_at: string;
  photo_path: string | null;
}

export interface RefineRequest {
  /** The provider whose model, as chosen in Settings, answers. */
  provider: string;
  instruction: string;
}

/** What the AI proposes: whole sections, to be stored only when accepted. Nothing is saved by asking. */
export interface RefineProposal {
  /** The profile as it was when the request came in. */
  base: ProfileData;
  /** Only the sections that differ from `base`, each complete. */
  sections: Record<string, unknown>;
  note: string | null;
}

export interface RefineAcceptRequest {
  base: ProfileData;
  sections: Record<string, unknown>;
}

/** An earlier version of the profile; `reason` is what replaced it. */
export interface ProfileVersion {
  id: string;
  reason: 'refine' | 'synthesize' | 'put_back' | string;
  created_at: string;
}

export interface ProfileVersionDetail extends ProfileVersion {
  data: ProfileData;
}

export interface SynthesizeRequest {
  /** The provider whose model, as chosen in Settings, to synthesize with. */
  provider: string;
  guidance?: string | null;
}

// Job Postings
export interface JobPostingCreate {
  title: string;
  company: string;
  description: string;
  source_url?: string | null;
  raw_text?: string | null;
  requirements?: Record<string, unknown> | null;
}

export interface JobPostingUpdate {
  title?: string | null;
  company?: string | null;
  description?: string | null;
  source_url?: string | null;
  raw_text?: string | null;
  requirements?: Record<string, unknown> | null;
}

export interface JobPostingDraft {
  title: string;
  company: string;
  description: string;
  source_url?: string | null;
  raw_text?: string | null;
  requirements?: Record<string, unknown> | null;
}

export interface JobPostingResponse {
  id: string;
  title: string;
  company: string;
  description: string;
  source_url: string | null;
  raw_text: string | null;
  requirements: Record<string, unknown> | null;
  created_at: string;
  updated_at: string;
}

export interface ScrapeRequest {
  url: string;
}

export interface ParseRequest {
  raw_text: string;
}

// Sites
export interface PortfolioGenerateRequest {
  theme: string;
  /** null or missing: the whole profile; a list: only these documents. */
  document_ids?: string[] | null;
  /** The ids of the last choice the dialog opened with (null for none): a page that is behind gets a 409. */
  documents_seen?: string[] | null;
}

export interface TargetedGenerateRequest {
  job_posting_id: string;
  theme: string;
  document_ids?: string[] | null;
}

// The server's words (SiteStatus in src-api/app/schemas/sites.py); an API test compares them.
export type SiteStatus = 'queued' | 'generating' | 'ready' | 'failed';

export interface SiteResponse {
  id: string;
  slug: string;
  type: string;
  theme: string;
  status: SiteStatus;
  error_message: string | null;
  output_path: string;
  public_url: string;
  stale: boolean;
  job_posting_id: string | null;
  // The posting's title and company (targeted sites; null when the posting is gone).
  job_posting_title?: string | null;
  job_posting_company?: string | null;
  // The site keeps its own text and can be opened at /app/sites/:id.
  has_content?: boolean;
  // Targeted sites: false when no model was set up and the whole profile was used; null for
  // a portfolio and for sites made before this was recorded.
  tailored?: boolean | null;
  /** The revision of the stored text (0 when it has none). */
  revision: number;
  /** The person saved changes (or put a version back) since the last build from the profile. */
  edited: boolean;
  /** What the next or running build uses: the profile (and a model), or the stored text. */
  build_from: 'profile' | 'content';
  /** The documents the row speaks of; null or missing: the whole profile. Missing from an older API. */
  documents?: ChosenDocument[] | null;
  /** The last choice asked for, whether or not the text came from it; what a dialog opens with. */
  documents_asked?: ChosenDocument[] | null;
  /** Entries of the profile that the chosen documents do not support. */
  left_out?: LeftOutEntry[] | null;
  /** "reading" while the chosen documents are being read. */
  step?: 'reading' | null;
  /**
   * What the conversation beside the page may use besides the text: what was read from the chosen
   * documents, the profile, or only the site's last saved text. Missing from an older API.
   */
  chat_source?: 'documents' | 'profile' | 'text';
  generated_at: string | null;
  created_at: string;
  updated_at: string;
}

// What a site says: the shape of a profile after tailoring, without basics.photo.
export type SiteContent = ProfileData;

export interface SiteContentResponse {
  content: SiteContent;
  revision: number;
  /** The person saved changes to the text since it was made. */
  edited: boolean;
  /** What this page shows with a place to edit it: section, then the fields (the content's own names). */
  printed: Record<string, string[]>;
}

/** The answer to a save or a put back: the text as stored, and the row, which is now being published. */
export interface SiteSavedResponse extends SiteContentResponse {
  site: SiteResponse;
}

/** An earlier text of a site; `reason` is what replaced it (`edit`, `chat`, `put_back`, `again`). */
export interface SiteVersion {
  id: string;
  reason: string;
  created_at: string;
}

export interface SiteVersionDetail extends SiteVersion {
  content: SiteContent;
}

// Preview
export interface PreviewRequest {
  theme: string;
  site_type: string;
  job_posting_id?: string;
}

export interface PreviewResponse {
  preview_id: string;
}

// Settings
export interface APIKeySaveRequest {
  provider: string;
  api_key: string;
}

export interface APIKeySaveResponse {
  provider: string;
  saved: boolean;
}

export interface APIKeyStatusResponse {
  provider: string;
  is_set: boolean;
  selected_model: string | null;
}

export interface ModelInfo {
  id: string;
  name: string | null;
}

export interface ModelListResponse {
  provider: string;
  models: ModelInfo[];
}

export interface ModelSelectRequest {
  model: string;
}

export interface TestConnectionRequest {
  provider: string;
  model?: string | null;
}

export interface TestConnectionResponse {
  provider: string;
  status: string;
  message: string | null;
}

/** A change asked for beside a site: the page as it is now, and the conversation so far. */
export interface RefineSiteRequest {
  provider: string;
  message: string;
  content: SiteContent;
  turns: { you: string; answer: string; undone: boolean }[];
  before: Record<string, unknown> | null;
}
