import React from 'react';
import { WorkExperienceGroup } from '../types/portfolio';
import { DateRange } from './DateRange';
import { TimelineEntry } from './TimelineEntry';
import { companyOf, item, mark, markLine } from '../lib/mark';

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
        title={mark(position, 'title')}
        subtitle={mark(position, 'company')}
        startDate={position.startDate}
        endDate={position.endDate}
        owner={position}
        location={showLocation ? position.location : undefined}
        highlights={position.responsibilities?.map((line, i) => markLine(position, 'responsibilities', i, line))}
        attributes={{ ...item(position), ...companyOf(group) }}
        className={className}
        titleClassName={titleClassName}
        subtitleClassName={subtitleClassName}
        dateClassName={dateClassName}
        highlightClassName={highlightClassName}
        highlightBullet={highlightBullet}
      />
    );
  }

  const heading = mark(group, 'company');
  return (
    <div className={className} {...companyOf(group)}>
      {heading && <h3 className={companyClassName}>{heading}</h3>}
      <div className={positionsClassName}>
        {group.positions.map((position, idx) => {
          const title = mark(position, 'title');
          const ownCompany = position.showCompany && mark(position, 'company');
          return (
          <div key={idx} className={positionClassName} {...item(position)}>
            {(title || ownCompany) && (
              <div>
                {title && <h4 className={positionTitleClassName}>{title}</h4>}
                {ownCompany && (
                  <p className={ownCompanyClassName ?? subtitleClassName}>{ownCompany}</p>
                )}
              </div>
            )}
            <div>
              <DateRange startDate={position.startDate} endDate={position.endDate} owner={position} className={dateClassName} />
              {showLocation && position.location && <p className={dateClassName}>{position.location}</p>}
            </div>
            {position.responsibilities && position.responsibilities.length > 0 && (
              <ul>
                {position.responsibilities.map((line, i) => (
                  <li key={i} className={highlightClassName}>
                    {highlightBullet && <span>{highlightBullet}</span>}
                    <span>{markLine(position, 'responsibilities', i, line)}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
          );
        })}
      </div>
    </div>
  );
}
