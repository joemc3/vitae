import React from 'react';

interface DateRangeProps {
  startDate?: string;
  endDate?: string;
  className?: string;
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

export function DateRange({ className, ...dates }: DateRangeProps) {
  const startDate = dates.startDate?.trim();
  const endDate = dates.endDate?.trim();
  if (!startDate && !endDate) return null;

  if (!startDate && endDate) {
    const year = YEAR_MONTH.exec(endDate)?.[1];
    return <span className={className}>{year ?? (endDate.toLowerCase() === 'present' ? 'Present' : endDate)}</span>;
  }

  const start = startDate ? formatDate(startDate) : '';
  const end = endDate ? formatDate(endDate) : '';

  return (
    <span className={className}>
      {start}{start && end ? ' \u2013 ' : ''}{end}
    </span>
  );
}
