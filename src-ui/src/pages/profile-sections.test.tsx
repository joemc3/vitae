import { describe, it, expect, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { renderProfile } from '@/test/profile-harness';
import { FULL, ended } from '@/test/profile-fixture';
import type { ProfileData } from '@/types/api';

vi.mock('@/services/api', async () => await import('@/test/fake-api'));
vi.mock('@/components/PhotoUpload', () => ({ PhotoUpload: () => null }));
vi.mock('@/hooks/use-settings', () => ({ useApiKeyStatuses: () => ({ data: [] }) }));

// The page is up when its first card is.
async function renderPage(data: ProfileData) {
  renderProfile(data);
  await screen.findByText('Basics');
}

// The textual leaves of a value.
function leaves(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) value.forEach((v) => leaves(v, out));
  else if (value && typeof value === 'object') Object.values(value).forEach((v) => leaves(v, out));
  return out;
}

describe('Profile page shows what goes public', () => {
  it('shows every value of every section', async () => {
    await renderPage(FULL);
    const text = document.body.textContent ?? '';
    // The basics sit in fields, not in text nodes of their own: look for the values in the text.
    // employer_group is the one field the page does not show: it is only a label that ties
    // entries to one company, and printing it would show a person an internal value.
    const hidden = new Set(FULL.experience.map((e) => e.employer_group));
    const missing = leaves(FULL)
      .filter((v) => !hidden.has(v))
      .filter((v) => !text.includes(v));
    expect(missing).toEqual([]);
  });

  // profile_transform.py: the end date if there is one, else Present for a current job.
  it('ends a job as the public page does', async () => {
    await renderPage({
      experience: [
        { company: 'Contoso Ltd', start_date: 'Feb 2019', current: true },
        { company: 'Fabrikam', start_date: 'Feb 2019', end_date: 'Nov 2024', current: true },
        ended,
      ],
    });
    expect(screen.getByText('Contoso Ltd · Feb 2019 – Present')).toBeInTheDocument();
    expect(screen.getByText('Fabrikam · Feb 2019 – Nov 2024')).toBeInTheDocument();
    expect(screen.getByText('Northwind Traders · Jan 2015 – Dec 2018')).toBeInTheDocument();
  });

  it('names the new sections as the public page does', async () => {
    await renderPage(FULL);
    for (const name of ['Publications', 'Awards', 'Volunteer Experience', 'Languages']) {
      expect(screen.getByText(name)).toBeInTheDocument();
    }
  });

  it('makes a link only of an http or https address', async () => {
    await renderPage({
      publications: [
        { title: 'Safe', url: 'https://journal.example/a' },
        { title: 'Unsafe', url: 'javascript:alert(1)' },
        { title: 'Odd', url: 'ftp://files.example/b' },
      ],
    });
    expect(screen.getByRole('link', { name: 'https://journal.example/a' })).toHaveAttribute(
      'href',
      'https://journal.example/a'
    );
    expect(screen.getByText('javascript:alert(1)')).toBeInTheDocument();
    expect(screen.getByText('ftp://files.example/b')).toBeInTheDocument();
    // The page also links to Settings (no model is set up here, and the text box says where).
    expect(screen.getAllByRole('link').filter((l) => l.textContent !== 'Settings')).toHaveLength(1);
  });

  it('leaves no stray separators where values are missing', async () => {
    await renderPage({
      experience: [{ title: 'Engineer', company: 'Acme', start_date: 'Jan 2020', current: true }],
      education: [{ degree: 'BA', institution: 'Hooli College' }],
      certifications: [{ name: 'Cert', expiration: 'Jan 2030' }],
      publications: [{ title: 'Paper', venue: 'Venue' }],
      awards: [{ title: 'Prize', date: '2020' }],
      volunteer: [{ role: 'Helper', organization: 'Org' }],
    });
    const lines = ['Acme · Jan 2020 – Present', 'Hooli College', 'Expires Jan 2030', 'Venue', '2020', 'Org'];
    for (const line of lines) expect(screen.getByText(line)).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/·\s*(–|·|$)|–\s*$|^\s*[·–]/m);
  });

  // Found at 390 px in the browser: the model choice and Re-synthesize ran off the screen.
  it('lets the header controls wrap on a narrow screen', async () => {
    await renderPage(FULL);
    const controls = screen.getByRole('button', { name: 'Re-synthesize' }).parentElement!;
    expect(controls.className).toContain('flex-wrap');
    expect(controls.parentElement!.className).toContain('flex-wrap');
  });
});
