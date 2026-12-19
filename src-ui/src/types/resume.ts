export interface GeneralResumeRequest {
  theme: string;
  page_target: number;
  /** null: made from the whole profile. */
  document_ids?: string[] | null;
}

export interface TargetedResumeRequest {
  job_posting_id: string;
  theme: string;
  page_target: number;
  document_ids?: string[] | null;
}

export interface ChosenDocument {
  id: string;
  name: string;
}

export interface LeftOutEntry {
  section: string;
  label: string;
}

export interface ResumeResponse {
  id: string;
  type: string; // "general" | "targeted"
  theme: string;
  page_target: number;
  actual_pages: number | null;
  status: string;
  error_message: string | null;
  stale: boolean;
  /** This is the PDF the person's portfolio offers. Missing from an older API. */
  on_portfolio?: boolean;
  /** The server's pick: the general resume PDF the portfolio offers once it is generated. */
  newest_general: boolean;
  /** The PDF does not show the last saved text. Missing from an older API. */
  pdf_behind?: boolean;
  /** The documents it is made from; null or missing: the whole profile. Missing from an older API. */
  documents?: ChosenDocument[] | null;
  /** Entries of the profile that the chosen documents do not support. Missing from an older API. */
  left_out?: LeftOutEntry[] | null;
  /** "reading" while the chosen documents are being read. Missing from an older API. */
  step?: 'reading' | null;
  job_posting_id: string | null;
  job_posting_title: string | null;
  generated_at: string | null;
  created_at: string;
}

export interface ResumeContent {
  basics?: {
    name?: string;
    title?: string;
    email?: string;
    phone?: string;
    location?: string;
    linkedin?: string;
    website?: string;
  };
  summary?: string;
  experience?: {
    company?: string;
    title?: string;
    start_date?: string;
    end_date?: string;
    bullets?: string[];
    employer_group?: string;
  }[];
  skills?: { category?: string; items?: string[] }[];
  education?: { institution?: string; degree?: string; end_date?: string }[];
  certifications?: { name?: string; issuer?: string; date?: string }[];
  projects?: { name?: string; description?: string; technologies?: string[] }[];
  publications?: { title?: string; venue?: string; date?: string }[];
  awards?: { title?: string; issuer?: string; date?: string }[];
  languages?: { language?: string; proficiency?: string }[];
}

export interface ResumeContentResponse {
  content: ResumeContent;
  revision: number;
  pdf_revision: number;
  render_error: string | null;
  pages: number | null;
  page_target: number;
  /** A new PDF of this resume becomes public at once. Missing from an older API. */
  public?: boolean;
}

/** One earlier text of a resume, as the list gives it. */
export interface ResumeVersion {
  id: string;
  /** What came after it: `edit`, `chat`, `put_back`, `again`. */
  reason: string;
  created_at: string;
}

export interface ResumeVersionDetail extends ResumeVersion {
  content: ResumeContent;
}

/** One message to the conversation beside a resume. Nothing is stored by it. */
export interface RefineResumeRequest {
  provider: string;
  message: string;
  /** The page as it is now, typed text included. */
  content: ResumeContent;
  /** The last ten answered messages. */
  turns: { you: string; answer: string; undone: boolean }[];
  /** The sections of the newest change as they were before it, or null. */
  before: Record<string, unknown> | null;
}
