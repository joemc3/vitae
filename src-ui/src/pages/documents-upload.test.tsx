import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import DocumentsPage from '@/pages/documents';

vi.mock('@/services/api', () => ({
  getPublicConfig: vi.fn().mockResolvedValue({
    registration_enabled: false,
    upload_extensions: ['.docx', '.md', '.pdf', '.pptx', '.txt', '.xlsx'],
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
    expect(await screen.findByText(/DOCX, MD, PDF, PPTX, TXT, XLSX, up to 10 MB each\./)).toBeInTheDocument();
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    expect(input.accept).toBe('.docx,.md,.pdf,.pptx,.txt,.xlsx');
    expect(input.accept).not.toContain('.doc,');
    expect(input.multiple).toBe(true);
  });
});
