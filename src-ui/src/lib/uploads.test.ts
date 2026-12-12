import { describe, it, expect, vi } from 'vitest';
import { checkFile, typeList, uploadEach, type UploadRules } from '@/lib/uploads';

const rules: UploadRules = { extensions: ['.docx', '.md', '.pdf', '.pptx', '.txt', '.xlsx'], maxMb: 10 };
const MB = 1024 * 1024;

function file(name: string, size = 10): File {
  const f = new File(['x'], name);
  Object.defineProperty(f, 'size', { value: size });
  return f;
}

describe('typeList', () => {
  it('names the types as the hint shows them', () => {
    expect(typeList(rules.extensions)).toBe('DOCX, MD, PDF, PPTX, TXT, XLSX');
  });
});

describe('checkFile', () => {
  it('accepts every advertised type, whatever the case of its extension', () => {
    for (const name of ['a.pdf', 'b.DOCX', 'c.md', 'd.txt', 'e.xlsx', 'f.pptx']) {
      expect(checkFile(file(name), rules)).toBeNull();
    }
  });

  it('refuses .doc with a way forward', () => {
    expect(checkFile(file('old.doc'), rules)).toMatch(/\.doc files are not supported yet/);
  });

  it('refuses other types and names the accepted ones', () => {
    expect(checkFile(file('photo.png'), rules)).toMatch(/accepted: DOCX, MD, PDF/);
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
      return {};
    });
    const outcome = await uploadEach(
      [
        file('a.pdf'),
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
      'b.txt',
      'server-says-413.pdf',
      'server-says-no.pdf',
    ]);
    expect(outcome.uploaded).toBe(2);
    expect(outcome.failed).toEqual([
      { name: 'old.doc', reason: '.doc files are not supported yet; save it as .docx or PDF' },
      { name: 'huge.pdf', reason: 'larger than the 10 MB limit' },
      { name: 'server-says-413.pdf', reason: 'larger than the 10 MB limit' },
      { name: 'server-says-no.pdf', reason: 'Bad file' },
    ]);
  });
});
