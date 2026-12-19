import React from 'react';
import { Award } from '../types/portfolio';
import { item, joinedMarks, mark } from '../lib/mark';

interface AwardItemProps {
  award: Award;
  className?: string;
  titleClassName?: string;
  detailClassName?: string;
}

export function AwardItem({ award, className, titleClassName, detailClassName }: AwardItemProps) {
  const detail = joinedMarks(' · ', [award, 'issuer'], [award, 'date']);
  const description = mark(award, 'description');
  return (
    <div className={className} {...item(award)}>
      <h3 className={titleClassName}>{mark(award, 'title')}</h3>
      {detail && <span className={detailClassName}>{detail}</span>}
      {description && <p>{description}</p>}
    </div>
  );
}
