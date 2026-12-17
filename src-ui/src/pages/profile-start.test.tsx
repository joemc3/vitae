import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { SynthesisProvider } from '@/contexts/synthesis-context';
import { ProfileFormsProvider } from '@/contexts/profile-forms-context';
import { RefineProvider } from '@/contexts/refine-context';
import ProfilePage from '@/pages/profile';
import * as api from '@/services/api';
import type { ProfileResponse } from '@/types/api';

vi.mock('@/services/api', () => ({
  getProfile: vi.fn(),
  startProfile: vi.fn(),
  synthesizeProfile: vi.fn(() => () => {}),
  getProfilePhoto: vi.fn(),
  getProfileVersions: vi.fn(async () => []),
}));
vi.mock('@/components/PhotoUpload', () => ({ PhotoUpload: () => null }));
let keys: { provider: string; is_set: boolean; selected_model: string }[] = [];
vi.mock('@/hooks/use-settings', () => ({ useApiKeyStatuses: () => ({ data: keys }) }));

const getProfile = vi.mocked(api.getProfile);
const startProfile = vi.mocked(api.startProfile);

const made = (name: string): ProfileResponse => ({
  id: 'p1',
  data: { basics: { name } },
  experience_groups: [],
  guidance: null,
  generated_at: null,
  created_at: '2026-12-01T00:00:00Z',
  updated_at: '2026-12-01T00:00:00Z',
  photo_path: null,
});
const none = { response: { status: 404 } };

beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.releasePointerCapture = () => {};
  Element.prototype.scrollIntoView = () => {};
});

beforeEach(() => {
  getProfile.mockReset();
  startProfile.mockReset();
  keys = [];
});

function page() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <SynthesisProvider>
        <ProfileFormsProvider personId="person-1">
          <RefineProvider>
            <MemoryRouter>
              <ProfilePage />
            </MemoryRouter>
          </RefineProvider>
        </ProfileFormsProvider>
      </SynthesisProvider>
    </QueryClientProvider>
  );
}

describe('Starting a profile by hand', () => {
  it('is offered without a model key, says what a key adds and links to Settings', async () => {
    getProfile.mockRejectedValue(none);
    page();
    expect(await screen.findByRole('button', { name: 'Start by hand' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Synthesize Profile/ })).toBeNull();
    expect(screen.getByText(/write the profile, tailor sites and resumes/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Settings' }).getAttribute('href')).toBe('/app/settings');
  });

  it('is offered beside Synthesize when a model is set', async () => {
    keys = [{ provider: 'anthropic', is_set: true, selected_model: 'claude-sonnet-5-5' }];
    getProfile.mockRejectedValue(none);
    page();
    expect(await screen.findByRole('button', { name: 'Start by hand' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Synthesize Profile/ })).toBeTruthy();
  });

  it('sends the name and then shows the profile', async () => {
    getProfile.mockRejectedValueOnce(none).mockResolvedValue(made('Jane Example'));
    startProfile.mockResolvedValue(made('Jane Example'));
    page();
    fireEvent.change(await screen.findByLabelText('Your name'), { target: { value: 'Jane Example' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start by hand' }));
    await waitFor(() => expect(startProfile).toHaveBeenCalledWith('Jane Example'));
    expect(await screen.findByText('Skills')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Start by hand' })).toBeNull();
  });

  it('shows the server sentence for a refused name and keeps the box', async () => {
    getProfile.mockRejectedValue(none);
    startProfile.mockRejectedValue({
      response: { status: 422, data: { detail: [{ loc: ['name'], msg: 'Enter a name. It cannot be left empty.' }] } },
    });
    page();
    await screen.findByLabelText('Your name');
    fireEvent.click(screen.getByRole('button', { name: 'Start by hand' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Enter a name. It cannot be left empty.');
  });

  it('on 409 loads the profile that exists instead of replacing it', async () => {
    getProfile.mockRejectedValueOnce(none).mockResolvedValue(made('Existing Person'));
    startProfile.mockRejectedValue({
      response: { status: 409, data: { detail: 'A profile already exists. Nothing was changed.' } },
    });
    page();
    fireEvent.change(await screen.findByLabelText('Your name'), { target: { value: 'Jane Example' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start by hand' }));
    await waitFor(() => expect(getProfile).toHaveBeenCalledTimes(2));
    expect(await screen.findByText('Skills')).toBeTruthy();
  });
});
