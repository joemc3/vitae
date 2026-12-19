import type { ReactNode } from 'react';
import { Education } from '../types/portfolio';
import { joinedMarks } from '../lib/mark';

/** "BSc in Maths"; just the degree or just the field when only one is given. */
export function degreeLine(edu: Pick<Education, 'degree' | 'fieldOfStudy'>): string {
  if (edu.degree && edu.fieldOfStudy) return `${edu.degree} in ${edu.fieldOfStudy}`;
  return edu.degree || edu.fieldOfStudy || '';
}

/** `degreeLine` for a page: with marks on, the degree and the field are two places. */
export function degreeText(edu: Education): ReactNode {
  return joinedMarks(' in ', [edu, 'degree'], [edu, 'fieldOfStudy']);
}
