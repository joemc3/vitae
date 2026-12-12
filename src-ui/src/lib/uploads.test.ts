import { describe, it, expect, vi } from 'vitest';
import { checkFile, failureText, typeList, uploadEach, type UploadRules } from '@/lib/uploads';

const rules: UploadRules = { extensions: ['.doc', '.docx', '.md', '.pdf', '.pptx', '.txt', '.xlsx'], maxMb: 10 };
const MB = 1024 * 1024;

function file(name: string, size = 10): File {
  const f = new File(['x'], name);
  Object.defineProperty(f, 'size', { value: size });
  return f;
}

describe('typeList', () => {
  it('names the types as the hint shows them', () => {
    expect(typeList(rules.extensions)).toBe('DOC, DOCX, MD, PDF, PPTX, TXT, XLSX');
  });
});

describe('checkFile', () => {
  it('accepts every advertised type, whatever the case of its extension', () => {
    for (const name of ['a.pdf', 'b.DOCX', 'c.md', 'd.txt', 'e.xlsx', 'f.pptx', 'g.doc', 'h.DOC']) {
      expect(checkFile(file(name), rules)).toBeNull();
    }
  });

  it('refuses .doc like any other type when the API does not list it', () => {
    const withoutDoc = { ...rules, extensions: rules.extensions.filter((e) => e !== '.doc') };
    expect(checkFile(file('old.doc'), withoutDoc)).toMatch(/this file type is not accepted \(accepted: DOCX,/);
  });

  it('refuses other types and names the accepted ones', () => {
    expect(checkFile(file('photo.png'), rules)).toMatch(/accepted: DOC, DOCX, MD, PDF/);
    expect(checkFile(file('noextension'), rules)).not.toBeNull();
  });

  it('takes a file at the limit and refuses one byte over', () => {
    expect(checkFile(file('at.pdf', 10 * MB), rules)).toBeNull();
    expect(checkFile(file('over.pdf', 10 * MB + 1), rules)).toBe('larger than the 10 MB limit');
  });
});

describe('uploadEach', () => {
  it('sends each acceptable file in its own request and reports the rest by name', async () => {
    const uploadOne = vi.fn(async (f: File) => {
      if (f.name === 'server-says-413.pdf') throw { response: { status: 413, data: '<html>nginx</html>' } };
      if (f.name === 'server-says-no.pdf') throw { response: { status: 400, data: { detail: 'Bad file' } } };
      if (f.name === 'old.doc')
        throw { response: { status: 422, data: { detail: 'old.doc is not a Word document (it looks like plain text)' } } };
      return {};
    });
    const outcome = await uploadEach(
      [
        file('a.pdf'),
        file('photo.png'),
        file('old.doc'),
        file('b.txt'),
        file('huge.pdf', 11 * MB),
        file('server-says-413.pdf'),
        file('server-says-no.pdf'),
      ],
      rules,
      uploadOne
    );

    expect(uploadOne.mock.calls.map(([f]) => f.name)).toEqual([
      'a.pdf',
      'old.doc',
      'b.txt',
      'server-says-413.pdf',
      'server-says-no.pdf',
    ]);
    expect(outcome.uploaded).toBe(2);
    expect(outcome.failed).toEqual([
      { name: 'photo.png', reason: 'this file type is not accepted (accepted: DOC, DOCX, MD, PDF, PPTX, TXT, XLSX)' },
      { name: 'old.doc', reason: 'old.doc is not a Word document (it looks like plain text)' },
      { name: 'huge.pdf', reason: 'larger than the 10 MB limit' },
      { name: 'server-says-413.pdf', reason: 'larger than the 10 MB limit' },
      { name: 'server-says-no.pdf', reason: 'Bad file' },
    ]);
  });
});

describe('failureText', () => {
  it('puts the name before a reason that does not mention it', () => {
    expect(failureText({ name: 'huge.pdf', reason: 'larger than the 10 MB limit' })).toBe(
      'huge.pdf: larger than the 10 MB limit'
    );
  });

  it('does not repeat the name when the reason starts with it', () => {
    const reason = 'old.doc is not a Word document (it looks like plain text)';
    expect(failureText({ name: 'old.doc', reason })).toBe(reason);
  });
});
