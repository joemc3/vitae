import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import DocumentsPage from '@/pages/documents';
import * as api from '@/services/api';
import type { DocumentResponse } from '@/types/api';

vi.mock('@/services/api', () => ({
  getPublicConfig: vi.fn().mockResolvedValue({
    registration_enabled: false,
    upload_extensions: ['.pdf', '.txt'],
    max_upload_size_mb: 10,
  }),
  getDocuments: vi.fn(),
  uploadDocuments: vi.fn(),
  deleteDocument: vi.fn(),
}));

const getDocuments = vi.mocked(api.getDocuments);
const uploadDocuments = vi.mocked(api.uploadDocuments);
const NO_TEXT = /No text could be read from this file/;

function doc(status: string, over: Partial<DocumentResponse> = {}): DocumentResponse {
  return {
    id: '1',
    filename: 'resume.pdf',
    content_type: 'application/pdf',
    file_size: 1000,
    status,
    error_message: null,
    parsed_text: status === 'completed' ? 'Jane Doe, engineer' : null,
    created_at: '2026-12-15T12:00:00Z',
    updated_at: '2026-12-15T12:00:00Z',
    ...over,
  };
}

function renderPage() {
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { staleTime: 30_000, retry: 1 } } })}
    >
      <DocumentsPage />
    </QueryClientProvider>
  );
}

const POLL = 3100;
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const hangs = () =>
  new Promise<DocumentResponse[]>((_, reject) => setTimeout(() => reject(new Error('timeout')), 10_000));

async function upload(container: HTMLElement, name = 'resume.pdf') {
  const input = container.querySelector('input[type="file"]') as HTMLInputElement;
  fireEvent.change(input, { target: { files: [new File(['x'], name)] } });
  await pass(0);
}

async function followToCompleted() {
  expect(screen.getByText('processing')).toBeInTheDocument();
  getDocuments.mockResolvedValue([doc('completed')]);
  await pass(POLL + 20_000);
  expect(screen.getByText('completed')).toBeInTheDocument();
  expect(screen.queryByText('processing')).toBeNull();
}

beforeEach(() => {
  vi.useFakeTimers();
  getDocuments.mockReset();
  uploadDocuments.mockReset();
});
afterEach(() => vi.useRealTimers());

describe('Documents list after an upload', () => {
  it('follows a document to completed without a reload', async () => {
    getDocuments.mockResolvedValueOnce([]);
    const { container } = renderPage();
    await pass(0);
    uploadDocuments.mockResolvedValue([doc('processing')]);
    getDocuments.mockResolvedValue([doc('processing')]);
    await upload(container);
    await followToCompleted();
  });

  it('follows it when the next list request fails, even with its retry', async () => {
    getDocuments.mockResolvedValueOnce([]);
    const { container } = renderPage();
    await pass(0);
    uploadDocuments.mockResolvedValue([doc('processing')]);
    getDocuments.mockRejectedValue(new Error('Network Error'));
    await upload(container);
    await pass(1500);
    await followToCompleted();
  });

  it('follows it when the next list request hangs until its time limit', async () => {
    getDocuments.mockResolvedValueOnce([]);
    const { container } = renderPage();
    await pass(0);
    uploadDocuments.mockResolvedValue([doc('processing')]);
    getDocuments.mockImplementation(hangs);
    await upload(container);
    await followToCompleted();
  });

  it('keeps the new row when a list answer from before the upload arrives after it', async () => {
    getDocuments.mockResolvedValueOnce([doc('processing', { id: 'old', filename: 'old.pdf' })]);
    const { container } = renderPage();
    await pass(0);
    let late!: (rows: DocumentResponse[]) => void;
    getDocuments.mockImplementationOnce(() => new Promise((resolve) => (late = resolve)));
    await pass(POLL); // the poll that is on its way
    uploadDocuments
      .mockResolvedValueOnce([doc('processing')])
      .mockImplementationOnce(() => new Promise(() => {})); // the batch goes on
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File(['x'], 'resume.pdf'), new File(['x'], 'two.pdf')] } });
    await pass(0);
    expect(screen.getByText('resume.pdf')).toBeInTheDocument();
    getDocuments.mockImplementation(hangs);
    await act(async () => late([doc('processing', { id: 'old', filename: 'old.pdf' })]));
    await pass(100);
    expect(screen.getByText('resume.pdf')).toBeInTheDocument();
  });

  it('does not show the new rows as the whole list while the first list is still loading', async () => {
    getDocuments.mockImplementationOnce(() => new Promise(() => {}));
    const { container } = renderPage();
    await pass(0);
    uploadDocuments.mockResolvedValue([doc('processing')]);
    let answer!: (rows: DocumentResponse[]) => void;
    getDocuments.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    await upload(container);
    expect(screen.queryByText('resume.pdf')).toBeNull();
    await act(async () => answer([doc('processing'), doc('completed', { id: 'old', filename: 'old.pdf' })]));
    await pass(0);
    expect(screen.getByText('resume.pdf')).toBeInTheDocument();
    expect(screen.getByText('old.pdf')).toBeInTheDocument();
  });

  it('shows each file as its own upload answers, before the batch ends', async () => {
    getDocuments.mockResolvedValueOnce([]);
    const { container } = renderPage();
    await pass(0);
    let second!: (rows: DocumentResponse[]) => void;
    uploadDocuments
      .mockResolvedValueOnce([doc('processing', { id: 'a', filename: 'one.pdf' })])
      .mockImplementationOnce(() => new Promise((resolve) => (second = resolve)));
    getDocuments.mockImplementation(hangs);
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File(['x'], 'one.pdf'), new File(['x'], 'two.pdf')] } });
    await pass(0);
    expect(screen.getByText('one.pdf')).toBeInTheDocument();
    expect(screen.queryByText('two.pdf')).toBeNull();
    second([doc('processing', { id: 'b', filename: 'two.pdf' })]);
    await pass(0);
    expect(screen.getByText('two.pdf')).toBeInTheDocument();
  });

  it('stops asking when nothing is processing', async () => {
    getDocuments.mockResolvedValue([doc('completed')]);
    renderPage();
    await pass(0);
    const calls = getDocuments.mock.calls.length;
    await pass(POLL * 3);
    expect(getDocuments.mock.calls.length).toBe(calls);
  });

  it('asks again every 3 seconds while one is processing', async () => {
    getDocuments.mockResolvedValue([doc('processing')]);
    renderPage();
    await pass(0);
    const calls = getDocuments.mock.calls.length;
    await pass(POLL * 2);
    expect(getDocuments.mock.calls.length).toBeGreaterThanOrEqual(calls + 2);
  });
});

describe('Documents row notes', () => {
  it('warns on a completed document with no text, also when it is only whitespace', async () => {
    getDocuments.mockResolvedValue([
      doc('completed', { id: 'a', parsed_text: '' }),
      doc('completed', { id: 'b', parsed_text: ' \n\t ' }),
      doc('completed', { id: 'c', parsed_text: null }),
    ]);
    renderPage();
    await pass(0);
    expect(screen.getAllByText(NO_TEXT)).toHaveLength(3);
  });

  it('badges a completed document with no text "No text", and one with text "completed"', async () => {
    getDocuments.mockResolvedValue([doc('completed', { id: 'a', parsed_text: '' }), doc('completed', { id: 'b' })]);
    renderPage();
    await pass(0);
    expect(screen.getByText('No text')).toBeInTheDocument();
    expect(screen.getAllByText('completed')).toHaveLength(1);
  });

  it('does not warn on a document with text or one still processing', async () => {
    getDocuments.mockResolvedValue([doc('completed', { id: 'a' }), doc('processing', { id: 'b' })]);
    renderPage();
    await pass(0);
    expect(screen.queryByText(NO_TEXT)).toBeNull();
  });

  it('shows a failed document reason on the row, once even when opened', async () => {
    getDocuments.mockResolvedValue([
      doc('failed', { error_message: 'The file is password protected.' }),
    ]);
    renderPage();
    await pass(0);
    expect(screen.getAllByText('The file is password protected.')).toHaveLength(1);
    fireEvent.click(screen.getByText('resume.pdf'));
    expect(screen.getAllByText('The file is password protected.')).toHaveLength(1);
  });

  it('says when a document could not be deleted', async () => {
    getDocuments.mockResolvedValue([doc('completed')]);
    vi.mocked(api.deleteDocument).mockRejectedValue(new Error('500'));
    const { container } = renderPage();
    await pass(0);
    fireEvent.click(container.querySelector('svg.lucide-trash-2, svg.lucide-trash2')!.closest('button')!);
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await pass(0);
    expect(screen.getByText(/could not be deleted/)).toBeInTheDocument();
  });

  it('takes a document that is already gone as deleted, and the list drops it', async () => {
    getDocuments.mockResolvedValueOnce([doc('completed')]);
    vi.mocked(api.deleteDocument).mockRejectedValue({ response: { status: 404 } });
    const { container } = renderPage();
    await pass(0);
    getDocuments.mockResolvedValue([]);
    fireEvent.click(container.querySelector('svg.lucide-trash-2, svg.lucide-trash2')!.closest('button')!);
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await pass(0);
    expect(screen.queryByText(/could not be deleted/)).toBeNull();
    expect(screen.queryByText('resume.pdf')).toBeNull();
  });
});
