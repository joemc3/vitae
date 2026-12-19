import React from 'react';
import { Contact } from '../types/portfolio';
import { ExternalLink } from './ExternalLink';
import { mark } from '../lib/mark';

interface ContactBarProps {
  contact: Contact;
  className?: string;
  linkClassName?: string;
}

export function ContactBar({ contact, className, linkClassName }: ContactBarProps) {
  const email = mark(contact, 'email');
  const phone = mark(contact, 'phone');
  const website = mark(contact, 'website');
  const hasContent = email || phone || website ||
    (contact.socialLinks && contact.socialLinks.length > 0);

  if (!hasContent) return null;

  return (
    <div className={className}>
      {email && (
        <a href={`mailto:${contact.email}`} className={linkClassName}>
          {email}
        </a>
      )}
      {phone && (
        <a href={`tel:${contact.phone}`} className={linkClassName}>
          {phone}
        </a>
      )}
      {website && (
        <ExternalLink href={contact.website ?? ''} className={linkClassName}>
          {website}
        </ExternalLink>
      )}
      {contact.socialLinks?.map((link, idx) => (
        <ExternalLink key={idx} href={link.url} className={linkClassName}>
          {link.platform}
        </ExternalLink>
      ))}
    </div>
  );
}
