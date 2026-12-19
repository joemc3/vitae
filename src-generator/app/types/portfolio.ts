/**
 * TypeScript types for portfolio data.
 * Aligned with JSON Resume schema. This is the contract between
 * the Python backend and the Next.js generator.
 */

/** Where an object stands in the content and where each of its fields is typed. Only the
 *  editing view's data has it (`transform_profile_for_generator(paths=True)`); a build has none. */
export interface Marks {
  /** The place of the entry in the content: "experience.2". Not on profile, contact or a group. */
  item?: string;
  /** On a group: the content indexes of its positions, ascending, as data-company says them: "0 2". */
  company?: string;
  /** The generator's field name -> the content's path, only for fields that are there in the content. */
  fields: Record<string, string>;
  /** A heading over several positions: the other paths the same typing writes. */
  shared?: Record<string, string[]>;
}

export interface Profile {
  marks?: Marks;
  fullName: string;
  title: string;
  summary?: string;
  photo?: string;
  location?: string;
}

export interface SocialLink {
  platform: string;
  url: string;
}

export interface Contact {
  marks?: Marks;
  email?: string;
  phone?: string;
  website?: string;
  socialLinks?: SocialLink[];
}

export interface WorkExperience {
  company: string;
  location?: string;
  title: string;
  startDate: string;
  endDate: string;
  responsibilities?: string[];
}

/** A position as shown under its company. `showCompany` is set when its own company
 *  name really differs from the heading (positions grouped by hand). */
export interface WorkPosition extends WorkExperience {
  marks?: Marks;
  showCompany?: boolean;
}

/** One employer with its positions, in the order to show them. */
export interface WorkExperienceGroup {
  marks?: Marks;
  company: string;
  positions: WorkPosition[];
}

export interface Project {
  marks?: Marks;
  name: string;
  description: string;
  role?: string;
  technologies?: string[];
  outcomes?: string[];
  url?: string;
}

export interface Education {
  marks?: Marks;
  institution: string;
  degree: string;
  fieldOfStudy?: string;
  startDate?: string;
  endDate: string;
  notes?: string;
}

export interface SkillCategory {
  marks?: Marks;
  category: string;
  items: string[];
}

export interface Certification {
  marks?: Marks;
  name: string;
  issuer?: string;
  dateObtained?: string;
  expiration?: string;
  credentialId?: string;
}

export interface Publication {
  marks?: Marks;
  title: string;
  venue?: string;
  date?: string;
  url?: string;
}

export interface Award {
  marks?: Marks;
  title: string;
  issuer?: string;
  date?: string;
  description?: string;
}

export interface Volunteer {
  marks?: Marks;
  organization: string;
  role?: string;
  startDate?: string;
  endDate?: string;
  description?: string;
}

export interface LanguageSkill {
  marks?: Marks;
  language: string;
  proficiency?: string;
}

export interface Theme {
  name: string;
  layoutOptions?: Record<string, unknown>;
}

export interface JobPosting {
  company: string;
  title: string;
  description: string;
}

export interface PortfolioData {
  profile: Profile;
  contact: Contact;
  workExperience: WorkExperience[];
  /** The same positions grouped by employer. Absent in data made before grouping: then
   *  every position stands alone, as it always did. */
  workExperienceGroups?: WorkExperienceGroup[];
  projects: Project[];
  education: Education[];
  skills: SkillCategory[];
  certifications: Certification[];
  publications: Publication[];
  awards: Award[];
  volunteer: Volunteer[];
  languages: LanguageSkill[];
  theme: Theme;
  siteType: 'portfolio' | 'targeted';
  jobPosting?: JobPosting;
  hasResume?: boolean;
}
