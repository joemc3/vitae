import React from 'react';
import { Certification } from '../types/portfolio';
import { item, mark } from '../lib/mark';

interface CertificationItemProps {
  cert: Certification;
  className?: string;
  nameClassName?: string;
  detailClassName?: string;
}

export function CertificationItem({ cert, className, nameClassName, detailClassName }: CertificationItemProps) {
  const issuer = mark(cert, 'issuer');
  const obtained = mark(cert, 'dateObtained');
  const expiration = mark(cert, 'expiration');
  const credentialId = mark(cert, 'credentialId');
  return (
    <div className={className} {...item(cert)}>
      <h3 className={nameClassName}>{mark(cert, 'name')}</h3>
      {issuer && <p className={detailClassName}>{issuer}</p>}
      {obtained && <p className={detailClassName}>Obtained: {obtained}</p>}
      {expiration && <p className={detailClassName}>Expires: {expiration}</p>}
      {credentialId && <p className={detailClassName}>ID: {credentialId}</p>}
    </div>
  );
}
