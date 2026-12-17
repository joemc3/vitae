import React from 'react';
import { Award } from '../types/portfolio';

interface AwardItemProps {
  award: Award;
  className?: string;
  titleClassName?: string;
  detailClassName?: string;
}

export function AwardItem({ award, className, titleClassName, detailClassName }: AwardItemProps) {
  return (
    <div className={className}>
      <h3 className={titleClassName}>{award.title}</h3>
      {(award.issuer || award.date) && (
        <span className={detailClassName}>{[award.issuer, award.date].filter(Boolean).join(' · ')}</span>
      )}
      {award.description && <p>{award.description}</p>}
    </div>
  );
}
