import React from 'react';
import { Publication } from '../types/portfolio';
import { ExternalLink } from './ExternalLink';
import { item, mark } from '../lib/mark';

interface PublicationItemProps {
  pub: Publication;
  className?: string;
  titleClassName?: string;
  detailClassName?: string;
  linkClassName?: string;
}

export function PublicationItem({ pub, className, titleClassName, detailClassName, linkClassName }: PublicationItemProps) {
  const text = mark(pub, 'title');
  const title = pub.url ? (
    <ExternalLink href={pub.url} className={linkClassName}>{text}</ExternalLink>
  ) : (
    <span className={titleClassName}>{text}</span>
  );
  const venue = mark(pub, 'venue');
  const date = mark(pub, 'date');

  return (
    <div className={className} {...item(pub)}>
      {title}
      {venue && <span className={detailClassName}>{venue}</span>}
      {date && <span className={detailClassName}>{date}</span>}
    </div>
  );
}
