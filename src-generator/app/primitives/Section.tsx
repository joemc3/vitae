import React from 'react';
import { addPlace, section } from '../lib/mark';

interface SectionProps {
  id: string;
  title: string;
  data: unknown[] | unknown | null | undefined;
  className?: string;
  containerClassName?: string;
  titleClassName?: string;
  children: React.ReactNode;
}

function isEmpty(data: unknown): boolean {
  if (data === null || data === undefined) return true;
  if (Array.isArray(data)) return data.length === 0;
  return false;
}

export function Section({ id, title, data, className, containerClassName, titleClassName, children }: SectionProps) {
  // A section with nothing in it is no section; the editing view leaves a place to add to it.
  if (isEmpty(data)) return addPlace(id);

  return (
    <section id={id} className={className} {...section(id)}>
      <div className={containerClassName}>
        <h2 className={titleClassName}>{title}</h2>
        {children}
      </div>
    </section>
  );
}
