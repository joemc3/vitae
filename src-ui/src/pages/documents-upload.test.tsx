import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import DocumentsPage from '@/pages/documents';
import { uploadDocuments } from '@/services/api';

vi.mock('@/services/api', () => ({
  getPublicConfig: vi.fn().mockResolvedValue({
    registration_enabled: false,
    upload_extensions: ['.doc', '.docx', '.md', '.pdf', '.pptx', '.txt', '.xlsx'],
    max_upload_size_mb: 10,
  }),
  getDocuments: vi.fn().mockResolvedValue([]),
  uploadDocuments: vi.fn(),
  deleteDocument: vi.fn(),
}));

describe('Documents upload zone', () => {
  it('offers and names exactly what the API accepts, with the size limit', async () => {
    const { container } = render(
      <QueryClientProvider client={new QueryClient()}>
        <DocumentsPage />
      </QueryClientProvider>
    );
    expect(await screen.findByText(/DOC, DOCX, MD, PDF, PPTX, TXT, XLSX, up to 10 MB each\./)).toBeInTheDocument();
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    expect(input.accept).toBe('.doc,.docx,.md,.pdf,.pptx,.txt,.xlsx');
    expect(input.multiple).toBe(true);
  });

  it('names a refused file once when the reason already names it', async () => {
    const reason = 'old.doc is not a Word document (it looks like plain text); rename it to .txt';
    vi.mocked(uploadDocuments).mockRejectedValueOnce({ response: { status: 422, data: { detail: reason } } });
    const { container } = render(
      <QueryClientProvider client={new QueryClient()}>
        <DocumentsPage />
      </QueryClientProvider>
    );
    await screen.findByText(/DOC, DOCX/);
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File(['x'], 'old.doc')] } });
    const item = await screen.findByText(reason);
    expect(item.tagName).toBe('LI');
    expect(item.textContent).toBe(reason);
    expect(screen.queryByText(/old\.doc: old\.doc/)).toBeNull();
  });
});
