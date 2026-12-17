import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SynthesisProvider } from '@/contexts/synthesis-context';
import { ProfileFormsProvider } from '@/contexts/profile-forms-context';
import { RefineProvider } from '@/contexts/refine-context';
import { MemoryRouter } from 'react-router-dom';
import ProfilePage from '@/pages/profile';
import * as api from '@/services/api';

vi.mock('@/services/api', () => ({ synthesizeProfile: vi.fn() }));
vi.mock('@/components/PhotoUpload', () => ({ PhotoUpload: () => null }));
vi.mock('@/hooks/use-profile', () => ({
  // No profile yet: the first-use screen with the Synthesize Profile button.
  useProfile: () => ({ data: undefined, isLoading: false, error: { response: { status: 404 } } }),
}));
vi.mock('@/hooks/use-settings', () => ({
  useApiKeyStatuses: () => ({
    data: [
      { provider: 'anthropic', is_set: true, selected_model: 'claude-sonnet-5-5' },
      { provider: 'openrouter', is_set: true, selected_model: 'anthropic/claude-3.5-sonnet' },
    ],
  }),
}));

type OnEvent = (event: string, payload: Record<string, unknown>) => void;
const synthesizeProfile = vi.mocked(api.synthesizeProfile);

beforeAll(() => {
  // Radix Select needs these, which jsdom lacks.
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.releasePointerCapture = () => {};
  Element.prototype.scrollIntoView = () => {};
});

beforeEach(() => {
  synthesizeProfile.mockReset();
  synthesizeProfile.mockReturnValue(() => {});
});

function renderPage() {
  render(
    <QueryClientProvider client={new QueryClient()}>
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

function chooseModel(label: RegExp) {
  const trigger = screen.getByRole('combobox', { name: 'Model' });
  fireEvent.keyDown(trigger, { key: 'Enter' });
  fireEvent.keyDown(screen.getByRole('option', { name: label }), { key: 'Enter' });
}

describe('Profile page synthesis', () => {
  it('sends the provider of the chosen model, not the bare model id', () => {
    renderPage();
    chooseModel(/anthropic\/claude-3\.5-sonnet \(openrouter\)/);
    fireEvent.click(screen.getByRole('button', { name: /Synthesize Profile/ }));
    expect(synthesizeProfile).toHaveBeenCalledTimes(1);
    expect(synthesizeProfile.mock.calls[0][0]).toEqual({ provider: 'openrouter' });
  });

  it('shows an error event as text and frees the button and the model choice', () => {
    renderPage();
    chooseModel(/claude-sonnet-5-5 \(anthropic\)/);
    fireEvent.click(screen.getByRole('button', { name: /Synthesize Profile/ }));

    expect(screen.getByRole('button', { name: /Synthesizing/ })).toBeDisabled();
    expect(screen.getByRole('combobox', { name: 'Model' })).toBeDisabled();

    const onEvent = synthesizeProfile.mock.calls[0][1] as OnEvent;
    const markup = 'Synthesis failed: invalid x-api-key <img src=x onerror="alert(1)">';
    act(() => onEvent('error', { message: markup }));

    expect(screen.getByText(markup)).toBeInTheDocument();
    expect(document.querySelector('img')).toBeNull();
    expect(screen.getByRole('button', { name: /Synthesize Profile/ })).toBeEnabled();
    expect(screen.getByRole('combobox', { name: 'Model' })).toBeEnabled();
  });

  it('frees the button when the request itself fails', () => {
    renderPage();
    chooseModel(/claude-sonnet-5-5 \(anthropic\)/);
    fireEvent.click(screen.getByRole('button', { name: /Synthesize Profile/ }));
    const onError = synthesizeProfile.mock.calls[0][2];
    act(() => onError('The connection closed before synthesis finished. Try again.'));
    expect(screen.getByText(/connection closed/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Synthesize Profile/ })).toBeEnabled();
  });

  it('shows a working indicator with the status while a first profile is made, and not after', () => {
    renderPage();
    expect(screen.queryByRole('status')).toBeNull();
    chooseModel(/claude-sonnet-5-5 \(anthropic\)/);
    fireEvent.click(screen.getByRole('button', { name: /Synthesize Profile/ }));
    const status = screen.getByRole('status');
    expect(status).toHaveTextContent('Starting...');
    expect(status.querySelector('svg.animate-spin')).not.toBeNull();

    const onEvent = synthesizeProfile.mock.calls[0][1] as OnEvent;
    act(() => onEvent('status', { message: 'Reading documents' }));
    expect(screen.getByRole('status')).toHaveTextContent('Reading documents');
    act(() => onEvent('error', { message: 'Synthesis failed.' }));
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('still shows the work, and then its failure, after leaving the page and coming back', () => {
    const client = new QueryClient();
    const view = (page: boolean) => (
      <QueryClientProvider client={client}>
        <SynthesisProvider>
          <ProfileFormsProvider personId="person-1">
            <RefineProvider><MemoryRouter>{page ? <ProfilePage /> : <p>another page</p>}</MemoryRouter></RefineProvider>
          </ProfileFormsProvider>
        </SynthesisProvider>
      </QueryClientProvider>
    );
    const { rerender } = render(view(true));
    chooseModel(/claude-sonnet-5-5 \(anthropic\)/);
    fireEvent.click(screen.getByRole('button', { name: /Synthesize Profile/ }));
    rerender(view(false));
    const onEvent = synthesizeProfile.mock.calls[0][1] as OnEvent;
    act(() => onEvent('status', { message: 'Reading documents' }));
    rerender(view(true));
    expect(screen.getByRole('status')).toHaveTextContent('Reading documents');
    expect(screen.getByRole('button', { name: /Synthesizing/ })).toBeDisabled();

    rerender(view(false));
    act(() => onEvent('error', { message: 'The key was refused.' }));
    rerender(view(true));
    expect(screen.getByText('The key was refused.')).toBeInTheDocument();
    expect(screen.queryByRole('status')).toBeNull();
  });
});
