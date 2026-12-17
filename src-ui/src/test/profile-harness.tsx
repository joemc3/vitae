import { render } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SynthesisProvider } from '@/contexts/synthesis-context';
import { ProfileFormsProvider } from '@/contexts/profile-forms-context';
import { RefineProvider } from '@/contexts/refine-context';
import { MemoryRouter } from 'react-router-dom';
import ProfilePage from '@/pages/profile';
import { fake } from '@/test/fake-api';
import type { ProfileData } from '@/types/api';

// Needs, in the test file (vi.mock is hoisted per file):
//   vi.mock('@/services/api', async () => await import('@/test/fake-api'));
//   vi.mock('@/components/PhotoUpload', () => ({ PhotoUpload: () => null }));
//   vi.mock('@/hooks/use-settings', () => ({ useApiKeyStatuses: () => ({ data: [] }) }));
export function renderProfile(data?: ProfileData, personId = 'person-1') {
  if (data) fake.reset(data);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const tree = (id: string) => (
    <QueryClientProvider client={queryClient}>
      <SynthesisProvider>
        <ProfileFormsProvider personId={id}>
          <RefineProvider key={id}>
            <MemoryRouter>
              <ProfilePage />
            </MemoryRouter>
          </RefineProvider>
        </ProfileFormsProvider>
      </SynthesisProvider>
    </QueryClientProvider>
  );
  const view = render(tree(personId));
  return { ...view, queryClient, again: (id = personId) => view.rerender(tree(id)) };
}
