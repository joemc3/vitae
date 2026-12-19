import React from 'react';
import { Marked, marksOn, markAs } from '../lib/mark';

interface DateRangeProps {
  startDate?: string;
  endDate?: string;
  className?: string;
  /** The entry the dates are from: with marks on, each date is a place of its own. */
  owner?: Marked;
}

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// Only "2015-03", "2015-3" and "2015-03-12..." are taken apart; any other text is printed as written.
const YEAR_MONTH = /^(\d{4})-(\d{1,2})(?:-.*)?$/;

function formatDate(date: string): string {
  if (date.toLowerCase() === 'present') return 'Present';

  const match = YEAR_MONTH.exec(date);
  if (!match) return date;
  const [, year, month] = match;
  const monthIndex = parseInt(month, 10) - 1;
  if (monthIndex >= 0 && monthIndex < 12) {
    return `${MONTH_NAMES[monthIndex]} ${year}`;
  }
  return year;
}

export function DateRange({ className, owner, ...dates }: DateRangeProps) {
  const startDate = dates.startDate?.trim();
  const endDate = dates.endDate?.trim();
  if (!startDate && !endDate) {
    // Nothing to print, but dates that are there and empty are places to type them.
    const fields = marksOn() ? owner?.marks?.fields : undefined;
    const places = fields && ((dates.startDate !== undefined && 'startDate' in fields) || (dates.endDate !== undefined && 'endDate' in fields));
    if (!places) return null;
  }

  // Only an end date: just its year, the way a bare year reads best.
  const onlyEnd = !startDate && endDate;
  const start = startDate ? formatDate(startDate) : '';
  const end = !endDate
    ? ''
    : onlyEnd
      ? (YEAR_MONTH.exec(endDate)?.[1] ?? (endDate.toLowerCase() === 'present' ? 'Present' : endDate))
      : formatDate(endDate);

  // A date the page does not print (a targeted page has no start date) is not a place either.
  const startPlace = dates.startDate === undefined ? start : markAs(owner, 'startDate', start);
  const endPlace = dates.endDate === undefined ? end : markAs(owner, 'endDate', end);

  return (
    <span className={className}>
      {startPlace}{start && end ? ' \u2013 ' : ''}{endPlace}
    </span>
  );
}
