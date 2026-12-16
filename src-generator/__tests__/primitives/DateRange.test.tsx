import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { DateRange } from '@/primitives';

describe('DateRange', () => {
  it('formats a full date range', () => {
    const { container } = render(<DateRange startDate="2020-01" endDate="2024-06" />);
    expect(container.textContent).toBe('Jan 2020 \u2013 Jun 2024');
  });

  it('shows Present for current roles', () => {
    const { container } = render(<DateRange startDate="2020-01" endDate="Present" />);
    expect(container.textContent).toBe('Jan 2020 \u2013 Present');
  });

  it('shows only end date when start is missing', () => {
    const { container } = render(<DateRange endDate="2018-05" />);
    expect(container.textContent).toBe('2018');
  });

  it('shows year-only for year-only input', () => {
    const { container } = render(<DateRange startDate="2020" endDate="2024" />);
    expect(container.textContent).toBe('2020 \u2013 2024');
  });

  it('renders nothing when both dates are missing', () => {
    const { container } = render(<DateRange />);
    expect(container.innerHTML).toBe('');
  });

  // Every form of date the server accepts (section_rules._is_date, employers.parse_date)
  // and what the page prints for it.
  const SERVER_ACCEPTS: [string, string, string][] = [
    // typed, as a start, as only an end
    ['2015', '2015', '2015'],
    ['2015-03', 'Mar 2015', '2015'],
    ['2015-3', 'Mar 2015', '2015'],
    ['2015-03-12', 'Mar 2015', '2015'],
    ['2015-03-12T00:00:00', 'Mar 2015', '2015'],
    ['Present', 'Present', 'Present'],
    ['present', 'Present', 'Present'],
    ['03-2015', '03-2015', '03-2015'],
    ['03/2015', '03/2015', '03/2015'],
    ['2015/03', '2015/03', '2015/03'],
    ['2015.03', '2015.03', '2015.03'],
    ['March 2015', 'March 2015', 'March 2015'],
    ['Mar 2015', 'Mar 2015', 'Mar 2015'],
    ['15 March 2015', '15 March 2015', '15 March 2015'],
    ['Mar-2015', 'Mar-2015', 'Mar-2015'],
    ['March 15, 2015', 'March 15, 2015', 'March 15, 2015'],
    ['Spring 2014', 'Spring 2014', 'Spring 2014'],
    ['Expected May 2027', 'Expected May 2027', 'Expected May 2027'],
    ['Expected 2027-05', 'Expected 2027-05', 'Expected 2027-05'],
    ['2015-2018', '2015-2018', '2015-2018'],
    ['Never', 'Never', 'Never'],
  ];

  it.each(SERVER_ACCEPTS)('prints %s as the server accepts it', (typed, asStart, asEnd) => {
    expect(render(<DateRange startDate={typed} />).container.textContent).toBe(asStart);
    expect(render(<DateRange endDate={typed} />).container.textContent).toBe(asEnd);
  });

  it('reads a stored date with spaces around it', () => {
    const { container } = render(<DateRange startDate=" 2015-03" endDate="2018-06 " />);
    expect(container.textContent).toBe('Mar 2015 \u2013 Jun 2018');
  });

  it('keeps the two ends of a range apart', () => {
    const { container } = render(<DateRange startDate="03-2015" endDate="06-2018" />);
    expect(container.textContent).toBe('03-2015 \u2013 06-2018');
  });
});
