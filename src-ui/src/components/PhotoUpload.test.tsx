import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { PhotoUpload } from '@/components/PhotoUpload';
import * as api from '@/services/api';

vi.mock('@/services/api', () => ({
  getProfilePhoto: vi.fn(),
  uploadPhoto: vi.fn(),
  deletePhoto: vi.fn(),
}));

const getProfilePhoto = vi.mocked(api.getProfilePhoto);
const created: string[] = [];
const revoked: string[] = [];

beforeEach(() => {
  getProfilePhoto.mockReset();
  created.length = 0;
  revoked.length = 0;
  let n = 0;
  URL.createObjectURL = vi.fn(() => {
    const u = `blob:http://localhost/photo-${(n += 1)}`;
    created.push(u);
    return u;
  });
  URL.revokeObjectURL = vi.fn((u: string) => void revoked.push(u));
});

function view(id: string, path: string | null, client = new QueryClient()) {
  const tree = (i: string, p: string | null) => (
    <QueryClientProvider client={client}>
      <PhotoUpload profileId={i} photoPath={p} />
    </QueryClientProvider>
  );
  const r = render(tree(id, path));
  return { ...r, again: (i: string, p: string | null) => r.rerender(tree(i, p)) };
}

describe('PhotoUpload', () => {
  it('shows the photo from a blob URL fetched through the app client, never a path with a token', async () => {
    getProfilePhoto.mockResolvedValue(new Blob(['x'], { type: 'image/png' }));
    view('p1', 'photos/u/profile.png');
    const img = await screen.findByAltText('Profile photo');
    expect(img.getAttribute('src')).toMatch(/^blob:/);
    expect(img.getAttribute('src')).not.toMatch(/token|Bearer|\/api\//);
    expect(getProfilePhoto).toHaveBeenCalledTimes(1);
  });

  it('asks for nothing when there is no photo', () => {
    view('p1', null);
    expect(getProfilePhoto).not.toHaveBeenCalled();
    expect(screen.queryByAltText('Profile photo')).toBeNull();
  });

  it('fetches again for a new photo path and lets the old URL go', async () => {
    getProfilePhoto.mockResolvedValue(new Blob(['x']));
    const v = view('p1', 'photos/u/profile.png');
    await screen.findByAltText('Profile photo');
    v.again('p1', 'photos/u/profile.jpg');
    await waitFor(() => expect(getProfilePhoto).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(revoked).toContain(created[0]));
  });

  it('fetches the picture again after an upload stored under the same path', async () => {
    getProfilePhoto.mockResolvedValue(new Blob(['x'], { type: 'image/png' }));
    vi.mocked(api.uploadPhoto).mockResolvedValue({} as Awaited<ReturnType<typeof api.uploadPhoto>>);
    const { container } = view('p1', 'photos/u/profile.png');
    await screen.findByAltText('Profile photo');
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File(['y'], 'new-face.png', { type: 'image/png' })] } });
    await waitFor(() => expect(api.uploadPhoto).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(getProfilePhoto).toHaveBeenCalledTimes(2));
  });

  it('lets the URL go when the component goes', async () => {
    getProfilePhoto.mockResolvedValue(new Blob(['x']));
    const v = view('p1', 'photos/u/profile.png');
    await screen.findByAltText('Profile photo');
    v.unmount();
    expect(revoked).toContain(created[0]);
  });

  it('says so when the photo cannot be loaded', async () => {
    getProfilePhoto.mockRejectedValue(new Error('Network Error'));
    view('p1', 'photos/u/profile.png');
    expect(await screen.findByText('The photo could not be loaded.')).toBeTruthy();
  });
});
