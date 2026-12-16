import React from 'react';
import { WorkExperienceGroup } from '../types/portfolio';
import { DateRange } from './DateRange';
import { TimelineEntry } from './TimelineEntry';

interface ExperienceEntryProps {
  group: WorkExperienceGroup;
  /** The portfolio pages show a position's location; the targeted pages do not. */
  showLocation?: boolean;

  // Used for a company with one position (which renders exactly as TimelineEntry does)
  // and, where it makes sense, for the positions of a company with several.
  className?: string;
  titleClassName?: string;
  subtitleClassName?: string;
  dateClassName?: string;
  highlightClassName?: string;
  highlightBullet?: React.ReactNode;

  // A company with several positions: the company is the heading, the positions stand
  // below it. No dates on the company: somebody who left and came back would seem never
  // to have left.
  companyClassName?: string;
  positionsClassName?: string;
  positionClassName?: string;
  positionTitleClassName?: string;
  /** The company name a position carries when it differs from the heading. */
  ownCompanyClassName?: string;
}

export function ExperienceEntry({
  group,
  showLocation = false,
  className,
  titleClassName,
  subtitleClassName,
  dateClassName,
  highlightClassName,
  highlightBullet = '▹',
  companyClassName,
  positionsClassName,
  positionClassName,
  positionTitleClassName,
  ownCompanyClassName,
}: ExperienceEntryProps) {
  if (group.positions.length === 1) {
    const position = group.positions[0];
    return (
      <TimelineEntry
        title={position.title}
        subtitle={position.company}
        startDate={position.startDate}
        endDate={position.endDate}
        location={showLocation ? position.location : undefined}
        highlights={position.responsibilities}
        className={className}
        titleClassName={titleClassName}
        subtitleClassName={subtitleClassName}
        dateClassName={dateClassName}
        highlightClassName={highlightClassName}
        highlightBullet={highlightBullet}
      />
    );
  }

  return (
    <div className={className}>
      {group.company && <h3 className={companyClassName}>{group.company}</h3>}
      <div className={positionsClassName}>
        {group.positions.map((position, idx) => (
          <div key={idx} className={positionClassName}>
            {(position.title || (position.showCompany && position.company)) && (
              <div>
                {position.title && <h4 className={positionTitleClassName}>{position.title}</h4>}
                {position.showCompany && position.company && (
                  <p className={ownCompanyClassName ?? subtitleClassName}>{position.company}</p>
                )}
              </div>
            )}
            <div>
              <DateRange startDate={position.startDate} endDate={position.endDate} className={dateClassName} />
              {showLocation && position.location && <p className={dateClassName}>{position.location}</p>}
            </div>
            {position.responsibilities && position.responsibilities.length > 0 && (
              <ul>
                {position.responsibilities.map((item, i) => (
                  <li key={i} className={highlightClassName}>
                    {highlightBullet && <span>{highlightBullet}</span>}
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
