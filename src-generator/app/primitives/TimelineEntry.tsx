import React from 'react';
import { DateRange } from './DateRange';

interface TimelineEntryProps {
  title: string;
  subtitle?: string;
  startDate?: string;
  endDate?: string;
  location?: string;
  description?: string;
  highlights?: string[];
  notes?: string;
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
  location,
  description,
  highlights,
  notes,
  className,
  titleClassName,
  subtitleClassName,
  dateClassName,
  highlightClassName,
  highlightBullet = '▹',
}: TimelineEntryProps) {
  // An entry saved with only one of the two (a company without a title, an institution
  // without a degree, or the other way round) shows it as the heading, not an empty one.
  const heading = title || subtitle;
  const sub = title ? subtitle : '';
  return (
    <div className={className}>
      {heading && (
        <div>
          <h3 className={titleClassName}>{heading}</h3>
          {sub && <p className={subtitleClassName}>{sub}</p>}
        </div>
      )}
      <div>
        <DateRange startDate={startDate} endDate={endDate} className={dateClassName} />
        {location && <p className={dateClassName}>{location}</p>}
      </div>
      {description && <p>{description}</p>}
      {highlights && highlights.length > 0 && (
        <ul>
          {highlights.map((item, idx) => (
            <li key={idx} className={highlightClassName}>
              {highlightBullet && <span>{highlightBullet}</span>}
              <span>{item}</span>
            </li>
          ))}
        </ul>
      )}
      {notes && <p>{notes}</p>}
    </div>
  );
}
