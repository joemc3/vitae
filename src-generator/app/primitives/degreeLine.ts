import { Education } from '../types/portfolio';

/** "BSc in Maths"; just the degree or just the field when only one is given. */
export function degreeLine(edu: Pick<Education, 'degree' | 'fieldOfStudy'>): string {
  if (edu.degree && edu.fieldOfStudy) return `${edu.degree} in ${edu.fieldOfStudy}`;
  return edu.degree || edu.fieldOfStudy || '';
}
