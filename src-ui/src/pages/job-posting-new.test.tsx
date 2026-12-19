import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import JobPostingNewPage from '@/pages/job-posting-new';
import * as api from '@/services/api';

vi.mock('@/services/api', () => ({
  scrapeJobPosting: vi.fn(),
  parseJobPosting: vi.fn(),
  createJobPosting: vi.fn(),
}));

const settle = () => act(() => new Promise((r) => setTimeout(r, 30)));

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <JobPostingNewPage />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

const fail = (status: number | undefined, detail?: unknown, data?: unknown) =>
  Object.assign(new Error('x'), status ? { response: { status, data: data ?? { detail } } } : {});

const draft = (over: object = {}) => ({
  title: 'Line Cook',
  company: 'Harbor Bistro',
  description: 'Cook on the line.',
  requirements: null,
  raw_text: 'Line Cook at Harbor Bistro. Cook on the line.',
  source_url: null,
  ...over,
});

const PASTED = 'Line Cook at Harbor Bistro. Cook on the line.';

async function pasteAndExtract(text = PASTED) {
  fireEvent.click(screen.getByRole('tab', { name: 'Paste Text' }));
  fireEvent.mouseDown(screen.getByRole('tab', { name: 'Paste Text' }));
  fireEvent.change(await screen.findByPlaceholderText(/Paste the full job/), {
    target: { value: text },
  });
  fireEvent.click(screen.getAllByRole('button', { name: 'Extract' }).find((b) => !b.hasAttribute('disabled'))!);
  await settle();
}

const field = (name: string) => screen.getByLabelText(name);

beforeEach(() => {
  vi.mocked(api.scrapeJobPosting).mockReset();
  vi.mocked(api.parseJobPosting).mockReset();
  vi.mocked(api.createJobPosting).mockReset();
});

describe('a draft comes back', () => {
  it('marks each empty field, focuses the first once, and keeps the paste box', async () => {
    vi.mocked(api.parseJobPosting).mockResolvedValue(draft({ title: '', company: '  ' }));
    renderPage();
    await pasteAndExtract();
    expect(field('Job Title')).toHaveAttribute('aria-invalid', 'true');
    expect(field('Company')).toHaveAttribute('aria-invalid', 'true');
    expect(field('Description')).not.toHaveAttribute('aria-invalid');
    expect(screen.getAllByText('Not found in the posting. Fill it in to save.')).toHaveLength(2);
    expect(screen.getByText('Still needed to save: the job title and the company.')).toBeInTheDocument();
    expect(field('Job Title')).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Save Job Posting' })).toBeDisabled();

    field('Company').focus();
    fireEvent.change(field('Job Title'), { target: { value: 'Cook' } });
    expect(field('Company')).toHaveFocus();
    expect(field('Job Title')).not.toHaveAttribute('aria-invalid');
    fireEvent.change(field('Company'), { target: { value: 'Harbor' } });
    expect(screen.getByRole('button', { name: 'Save Job Posting' })).toBeEnabled();
    fireEvent.change(field('Company'), { target: { value: '   ' } });
    expect(field('Company')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('button', { name: 'Save Job Posting' })).toBeDisabled();

    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Paste Text' }));
    expect(await screen.findByPlaceholderText(/Paste the full job/)).toHaveValue(PASTED);
  });

  it('survives requirements as text and a description of "" and says when it is the whole text', async () => {
    vi.mocked(api.parseJobPosting).mockResolvedValue(
      draft({ description: PASTED, requirements: 'none' as unknown as object })
    );
    renderPage();
    await pasteAndExtract();
    expect(screen.getByText(/This is the whole text you gave/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save Job Posting' }));
    await settle();
    expect(api.createJobPosting).toHaveBeenCalledWith(
      expect.objectContaining({ requirements: null, title: 'Line Cook' })
    );
  });

  it('disables the fields while an extraction runs', async () => {
    let resolve: (v: unknown) => void = () => {};
    vi.mocked(api.parseJobPosting)
      .mockResolvedValueOnce(draft())
      .mockReturnValueOnce(new Promise((r) => (resolve = r)) as never);
    renderPage();
    await pasteAndExtract();
    fireEvent.click(screen.getAllByRole('button', { name: 'Extract' })[0]);
    await settle();
    expect(field('Job Title')).toBeDisabled();
    await act(async () => resolve(draft({ title: 'Baker' })));
    expect(field('Job Title')).toHaveValue('Baker');
  });
});

describe('a failure', () => {
  it.each([
    ['a list', fail(422, [{ loc: ['body'], msg: 'bad' }]), 'The text could not be read.'],
    ['a proxy page', fail(504, undefined, '<html>Gateway</html>'), 'The server did not answer in time. Wait a moment and try again.'],
    ['no answer', fail(undefined), 'The server could not be reached. Check your connection and try again.'],
    ['too large', fail(413), 'That is too much text to send. Make it shorter and try again.'],
    ['a sentence', fail(422, 'The text is blank.'), 'The text is blank.'],
  ])('shows one sentence for %s', async (_n, err, sentence) => {
    vi.mocked(api.parseJobPosting).mockRejectedValue(err);
    renderPage();
    await pasteAndExtract();
    expect(screen.getByText(sentence)).toBeInTheDocument();
    expect(await screen.findByPlaceholderText(/Paste the full job/)).toHaveValue(PASTED);
  });

  it('opens the form with the pasted text as the description, marked in the hand-filled wording', async () => {
    vi.mocked(api.parseJobPosting).mockRejectedValue(fail(422, 'Nothing could be read.'));
    renderPage();
    await pasteAndExtract();
    fireEvent.click(screen.getByRole('button', { name: 'Fill it in myself' }));
    expect(field('Description')).toHaveValue(PASTED);
    expect(field('Job Title')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getAllByText('Fill this in to save.')).toHaveLength(2);
    expect(screen.queryByText(/Not found in the posting/)).toBeNull();
    expect(field('Job Title')).toHaveFocus();
  });

  it('keeps an address as the source only when it looks like one', async () => {
    vi.mocked(api.scrapeJobPosting).mockRejectedValue(fail(422, 'The site refused.'));
    vi.mocked(api.createJobPosting).mockResolvedValue({} as never);
    renderPage();
    fireEvent.change(screen.getByPlaceholderText(/jobs.example.com/), {
      target: { value: 'https://jobs.example.com/cook' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Extract' }));
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Fill it in myself' }));
    expect(field('Description')).toHaveValue('');
    fireEvent.change(field('Job Title'), { target: { value: 'Cook' } });
    fireEvent.change(field('Company'), { target: { value: 'Harbor' } });
    fireEvent.change(field('Description'), { target: { value: 'Cook.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Job Posting' }));
    await settle();
    expect(api.createJobPosting).toHaveBeenCalledWith(
      expect.objectContaining({ source_url: 'https://jobs.example.com/cook' })
    );
  });
});

describe('Enter details manually', () => {
  it('shows no marks until something is typed, then the hand-filled wording', async () => {
    renderPage();
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Manual Entry' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Enter details manually' }));
    expect(field('Job Title')).not.toHaveAttribute('aria-invalid');
    expect(screen.queryByText('Fill this in to save.')).toBeNull();
    fireEvent.change(field('Job Title'), { target: { value: 'Cook' } });
    expect(field('Company')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getAllByText('Fill this in to save.')).toHaveLength(2);
  });
});

describe('saving', () => {
  it('shows a list as detail as one sentence', async () => {
    vi.mocked(api.parseJobPosting).mockResolvedValue(draft());
    vi.mocked(api.createJobPosting).mockRejectedValue(fail(422, [{ msg: 'bad' }]));
    renderPage();
    await pasteAndExtract();
    fireEvent.click(screen.getByRole('button', { name: 'Save Job Posting' }));
    await settle();
    expect(screen.getByText('The posting could not be saved. Try again.')).toBeInTheDocument();
  });
});

describe('reading a second time', () => {
  const extractAgain = async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Extract' }));
    await settle();
  };
  const paste = (value: string) =>
    fireEvent.change(screen.getByPlaceholderText(/Paste the full job/), { target: { value } });
  const type = (name: string, value: string) => fireEvent.change(field(name), { target: { value } });

  it('keeps what was typed when the same text is read again, and when that fails', async () => {
    vi.mocked(api.parseJobPosting).mockResolvedValue(draft({ company: '' }));
    renderPage();
    await pasteAndExtract();
    type('Company', 'Typed Bistro');
    await extractAgain();
    expect(field('Company')).toHaveValue('Typed Bistro');
    expect(field('Job Title')).toHaveValue('Line Cook');
    vi.mocked(api.parseJobPosting).mockRejectedValueOnce(fail(422, 'The AI did not answer in time.'));
    await extractAgain();
    expect(screen.getByRole('alert')).toHaveTextContent('The AI did not answer in time.');
    expect(screen.queryByRole('button', { name: 'Fill it in myself' })).toBeNull();
    expect(field('Company')).toHaveValue('Typed Bistro');
  });

  it('keeps what was typed by hand before a text is read', async () => {
    vi.mocked(api.parseJobPosting).mockResolvedValue(draft({ company: '' }));
    renderPage();
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Manual Entry' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Enter details manually' }));
    type('Company', 'Typed Bistro');
    await pasteAndExtract();
    expect(field('Company')).toHaveValue('Typed Bistro');
  });

  it('sets a posting typed whole by hand aside when another is read', async () => {
    vi.mocked(api.parseJobPosting).mockResolvedValue(draft({ requirements: { required_skills: ['B skill'] } }));
    vi.mocked(api.createJobPosting).mockResolvedValue({} as never);
    renderPage();
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Manual Entry' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Enter details manually' }));
    type('Job Title', 'Host');
    type('Company', 'Typed Bistro');
    type('Description', 'Greet guests.');
    await pasteAndExtract();
    expect(field('Job Title')).toHaveValue('Line Cook');
    fireEvent.click(screen.getByRole('button', { name: 'Put it back' }));
    expect(field('Job Title')).toHaveValue('Host');
    fireEvent.click(screen.getByRole('button', { name: 'Save Job Posting' }));
    await settle();
    expect(vi.mocked(api.createJobPosting).mock.calls[0][0]).toMatchObject({
      title: 'Host', description: 'Greet guests.', requirements: null, raw_text: null,
    });
  });

  it('shows another posting as it is and can put the earlier one back', async () => {
    vi.mocked(api.parseJobPosting).mockResolvedValueOnce(draft({ company: '' }));
    renderPage();
    await pasteAndExtract();
    type('Company', 'Typed Bistro');
    vi.mocked(api.parseJobPosting).mockResolvedValueOnce(draft({ title: 'Host', company: '' }));
    paste('Host wanted.');
    await extractAgain();
    expect(field('Job Title')).toHaveValue('Host');
    expect(field('Company')).toHaveValue('');
    fireEvent.click(screen.getByRole('button', { name: 'Put it back' }));
    expect(field('Job Title')).toHaveValue('Line Cook');
    expect(field('Company')).toHaveValue('Typed Bistro');
  });

  it('never saves a posting with the address and requirements of the one before', async () => {
    vi.mocked(api.parseJobPosting).mockResolvedValueOnce(
      draft({ source_url: 'https://a.example/1', requirements: { required_skills: ['A skill'] } })
    );
    vi.mocked(api.createJobPosting).mockResolvedValue({} as never);
    renderPage();
    await pasteAndExtract();
    vi.mocked(api.parseJobPosting).mockRejectedValueOnce(fail(422, 'No.'));
    paste('Host wanted.');
    await extractAgain();
    expect(screen.queryByLabelText('Company')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Fill it in myself' }));
    type('Job Title', 'Host');
    type('Company', 'B Bistro');
    fireEvent.click(screen.getByRole('button', { name: 'Save Job Posting' }));
    await settle();
    expect(vi.mocked(api.createJobPosting).mock.calls[0][0]).toEqual({
      title: 'Host', company: 'B Bistro', description: 'Host wanted.',
      raw_text: 'Host wanted.', source_url: null, requirements: null,
    });
  });

  it('keeps the address that was refused for the text pasted after it', async () => {
    vi.mocked(api.scrapeJobPosting).mockRejectedValueOnce(fail(422, 'Refused.'));
    vi.mocked(api.parseJobPosting).mockResolvedValueOnce(draft());
    vi.mocked(api.createJobPosting).mockResolvedValue({} as never);
    renderPage();
    fireEvent.change(screen.getByPlaceholderText(/jobs\.example/), { target: { value: 'jobs.example.com/1' } });
    await extractAgain();
    await pasteAndExtract();
    expect(field('Web address (optional)')).toHaveValue('https://jobs.example.com/1');
    vi.mocked(api.parseJobPosting).mockResolvedValueOnce(draft());
    await extractAgain();
    fireEvent.click(screen.getByRole('button', { name: 'Save Job Posting' }));
    await settle();
    expect(vi.mocked(api.createJobPosting).mock.calls[0][0].source_url).toBe('https://jobs.example.com/1');
  });
});
