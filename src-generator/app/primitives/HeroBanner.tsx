import React from 'react';
import { Profile, Contact } from '../types/portfolio';
import { PhotoFrame } from './PhotoFrame';
import { mark } from '../lib/mark';

interface HeroBannerProps {
  profile: Profile;
  contact?: Contact;
  photoShape?: 'circle' | 'square' | 'rounded';
  photoSize?: string;
  className?: string;
  nameClassName?: string;
  titleClassName?: string;
  summaryClassName?: string;
  children?: React.ReactNode;
}

export function HeroBanner({
  profile,
  contact,
  photoShape = 'rounded',
  photoSize = 'w-32 h-32',
  className,
  nameClassName,
  titleClassName,
  summaryClassName,
  children,
}: HeroBannerProps) {
  const title = mark(profile, 'title');
  const summary = mark(profile, 'summary');
  return (
    <div className={className}>
      <PhotoFrame
        src={profile.photo}
        alt={profile.fullName}
        shape={photoShape}
        size={photoSize}
      />
      <h1 className={nameClassName}>{mark(profile, 'fullName')}</h1>
      {title && <p className={titleClassName}>{title}</p>}
      {summary && (
        <p className={summaryClassName}>{summary}</p>
      )}
      {children}
    </div>
  );
}
