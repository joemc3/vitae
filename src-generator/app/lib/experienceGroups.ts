import { PortfolioData, WorkExperienceGroup } from '../types/portfolio';

/**
 * The work entries grouped by employer. Data without `workExperienceGroups` (made
 * before grouping existed) gives one group per position, which renders as it always did.
 */
export function experienceGroups(data: PortfolioData): WorkExperienceGroup[] {
  if (data.workExperienceGroups) return data.workExperienceGroups;
  return data.workExperience.map((position) => ({ company: position.company, positions: [position] }));
}
