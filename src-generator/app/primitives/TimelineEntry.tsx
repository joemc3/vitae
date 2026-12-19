import React from 'react';
import { DateRange } from './DateRange';
import { hasText, Marked } from '../lib/mark';

interface TimelineEntryProps {
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  startDate?: string;
  endDate?: string;
  /** The entry the dates are from (see DateRange). */
  owner?: Marked;
  location?: string;
  description?: React.ReactNode;
  highlights?: React.ReactNode[];
  notes?: React.ReactNode;
  /** More attributes of the entry's own element (the editing view's marks). */
  attributes?: Record<string, string>;
  className?: string;
  titleClassName?: string;
  subtitleClassName?: string;
  dateClassName?: string;
  highlightClassName?: string;
  highlightBullet?: React.ReactNode;
}

export function TimelineEntry({
  title,
  subtitle,
  startDate,
  endDate,
  owner,
  location,
  description,
  highlights,
  notes,
  attributes,
  className,
  titleClassName,
  subtitleClassName,
  dateClassName,
  highlightClassName,
  highlightBullet = '▹',
}: TimelineEntryProps) {
  // An entry saved with only one of the two (a company without a title, an institution
  // without a degree, or the other way round) shows it as the heading, not an empty one.
  // `hasText`: a place that only exists to be typed in says nothing, so the other line is the
  // heading then, as on the public page, and the empty place stands below it.
  const turned = !hasText(title) && hasText(subtitle);
  const heading = turned ? subtitle : title || subtitle;
  const sub = turned ? title : title ? subtitle : '';
  return (
    <div className={className} {...attributes}>
      {heading && (
        <div>
          <h3 className={titleClassName}>{heading}</h3>
          {sub && <p className={subtitleClassName}>{sub}</p>}
        </div>
      )}
      <div>
        <DateRange startDate={startDate} endDate={endDate} owner={owner} className={dateClassName} />
        {location && <p className={dateClassName}>{location}</p>}
      </div>
      {description && <p>{description}</p>}
      {highlights && highlights.length > 0 && (
        <ul>
          {highlights.map((line, idx) => (
            <li key={idx} className={highlightClassName}>
              {highlightBullet && <span>{highlightBullet}</span>}
              <span>{line}</span>
            </li>
          ))}
        </ul>
      )}
      {notes && <p>{notes}</p>}
    </div>
  );
}
