import { useId, useRef } from 'react';
import { useDocuments } from '@/hooks/use-documents';
import { documentProblem } from '@/lib/document-usable';
import { goneIds, goneSentence } from '@/lib/document-choice';
import type { ChosenDocument } from '@/types/resume';
import { formatDate } from '@/lib/format-date';
import { Button } from '@/components/ui/button';

interface Props {
  /** null: the whole profile; a list: only these documents (it may be empty). */
  value: string[] | null;
  onChange: (value: string[] | null) => void;
  /** A sentence: the second choice is then disabled and says why. */
  unavailable?: string;
  /** The last choice (names for documents that have been deleted since). */
  asked?: ChosenDocument[] | null;
}

/** The "Made from" line of a dialog: the whole profile, or only documents that are ticked. */
export function DocumentChoice({ value, onChange, unavailable, asked }: Props) {
  const name = useId();
  const docs = useDocuments();
  // Ticks are kept while "My whole profile" is chosen, so that going back finds them.
  const kept = useRef<string[]>([]);
  if (value) kept.current = value;

  const only = value !== null;
  const list = docs.data
    ? [...docs.data].sort((a, b) => b.created_at.localeCompare(a.created_at))
    : undefined;
  // Ticked, but not in the list any more: shown as rows of their own, above the others.
  const gone = goneIds(value, list);
  const none = !!list && list.length === 0 && gone.length === 0;
  const secondOff = !!unavailable || none;

  const toggle = (id: string) => {
    if (!value) return;
    onChange(value.includes(id) ? value.filter((x) => x !== id) : [...value, id]);
  };

  return (
    <fieldset className="min-w-0 space-y-2">
      <legend className="mb-1 text-sm font-medium">Made from</legend>
      <label className="flex items-center gap-2 text-sm">
        <input
          type="radio"
          name={name}
          checked={!only}
          onChange={() => onChange(null)}
          className="h-4 w-4 accent-primary"
        />
        My whole profile
      </label>
      <label
        className={`flex items-center gap-2 text-sm ${secondOff ? 'text-muted-foreground' : ''}`}
      >
        <input
          type="radio"
          name={name}
          checked={only && !secondOff}
          disabled={secondOff}
          onChange={() => onChange(kept.current)}
          className="h-4 w-4 accent-primary"
        />
        Only these documents
      </label>
      {unavailable && <p className="pl-6 text-sm text-muted-foreground">{unavailable}</p>}
      {!unavailable && none && (
        <p className="pl-6 text-sm text-muted-foreground">
          You have no documents yet. Upload some on the Documents page.
        </p>
      )}
      {only && !secondOff && (
        <div className="space-y-2 pl-6">
          {docs.isLoading && (
            <p className="text-sm text-muted-foreground">Loading your documents…</p>
          )}
          {!list && docs.error && (
            <div className="space-y-2">
              <p className="text-sm text-destructive">Your documents could not be loaded.</p>
              <Button type="button" variant="outline" size="sm" onClick={() => void docs.refetch()}>
                Try again
              </Button>
            </div>
          )}
          {list && (list.length > 0 || gone.length > 0) && (
            <ul className="max-h-56 space-y-1 overflow-y-auto rounded-md border p-2">
              {gone.map((id) => (
                <li key={id}>
                  <label className="flex items-start gap-2 text-sm text-muted-foreground">
                    <input
                      type="checkbox"
                      checked
                      onChange={() => toggle(id)}
                      className="mt-0.5 h-4 w-4 shrink-0 accent-primary"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block break-words">
                        {asked?.find((d) => d.id === id)?.name ?? 'A document'}
                      </span>
                      <span className="block text-xs">has been deleted</span>
                    </span>
                  </label>
                </li>
              ))}
              {list.map((d) => {
                const problem = documentProblem(d);
                const ticked = !!value?.includes(d.id);
                return (
                  <li key={d.id}>
                    <label
                      className={`flex items-start gap-2 text-sm ${problem ? 'text-muted-foreground' : ''}`}
                    >
                      <input
                        type="checkbox"
                        checked={ticked}
                        // A ticked one that cannot be used any more can still be unticked.
                        disabled={!!problem && !ticked}
                        onChange={() => toggle(d.id)}
                        className="mt-0.5 h-4 w-4 shrink-0 accent-primary"
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block break-words" title={d.filename}>
                          {d.filename}
                        </span>
                        <span className="block text-xs text-muted-foreground">
                          {formatDate(d.created_at)}
                          {problem && ` · ${problem}`}
                        </span>
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
          )}
          {gone.length > 0 && (
            <p role="alert" className="text-sm text-destructive">
              {goneSentence(gone.length)}
            </p>
          )}
          <p className="text-xs text-muted-foreground">
            Uses only what these documents say. Your name and contact details, and corrections you
            made in your profile, are kept.
          </p>
        </div>
      )}
    </fieldset>
  );
}
