import { SECTION } from '@/components/profile/section-defs';
import { documentNames, groupLeftOut, madeFromWords } from '@/lib/made-from';
import type { ChosenDocument, LeftOutEntry } from '@/types/resume';
import type { SectionKey } from '@/components/profile/form-model';

/** The line with the documents a resume or site is made from; nothing for the whole profile. */
export function MadeFromLine({
  documents,
  status,
  buildFrom,
  className,
}: {
  documents: ChosenDocument[] | null | undefined;
  status: string;
  buildFrom?: string;
  className?: string;
}) {
  const words = madeFromWords(documents, status, buildFrom);
  if (!words || !documents) return null;
  const failed = words.endsWith('failed.');
  return (
    <p className={`break-words ${className ?? ''}`}>
      {failed ? words.replace(/\.$/, ':') : `${words}:`} {documentNames(documents)}
    </p>
  );
}

function sectionName(section: string): string {
  return SECTION[section as SectionKey]?.title ?? section;
}

/** What the chosen documents did not support. Null shows nothing, an empty list says so. */
export function LeftOut({
  entries,
  noun = 'resume',
  className,
}: {
  entries: LeftOutEntry[] | null | undefined;
  noun?: string;
  className?: string;
}) {
  if (!entries) return null;
  if (entries.length === 0) {
    return (
      <p className={className}>The documents you chose cover every entry of your profile.</p>
    );
  }
  return (
    <details className={className}>
      <summary className="cursor-pointer text-sm font-medium">
        Left out: {entries.length} {entries.length === 1 ? 'entry' : 'entries'} of your profile
      </summary>
      <div className="mt-2 space-y-2 text-sm">
        <p className="text-muted-foreground">
          This {noun} does not use them. Most likely the documents you chose do not mention them.
        </p>
        {groupLeftOut(entries).map(([section, labels]) => (
          <div key={section}>
            <p className="font-medium">{sectionName(section)}</p>
            {section === 'skills' ? (
              <p className="break-words">{labels.join(', ')}</p>
            ) : (
              <ul className="space-y-0.5">
                {labels.map((l, i) => (
                  <li key={i} className="break-words">
                    {l}
                  </li>
                ))}
              </ul>
            )}
          </div>
        ))}
      </div>
    </details>
  );
}
