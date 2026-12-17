// Shows what a comparison found: now on the left, the other profile on the right (one above the
// other on a phone, each side named). Everything that comes from the AI or the profile is shown
// as text, never as markup.
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import {
  rowsOf,
  type FieldChange,
  type Ident,
  type LineChange,
  type ProfileDiff,
  type Row,
  type Seg,
  type SectionDiff,
} from '@/lib/refine-diff';

type Side = 'now' | 'other';

const PLURAL: Record<string, string> = {
  'education entry': 'education entries',
  'volunteer entry': 'volunteer entries',
  entry: 'entries',
};
const plural = (noun: string, n: number) => (n === 1 ? noun : (PLURAL[noun] ?? `${noun}s`));

const TAG = {
  added: 'border-emerald-600/50 text-emerald-700 dark:text-emerald-400',
  removed: 'border-destructive/50 text-destructive',
  changed: 'border-amber-600/50 text-amber-700 dark:text-amber-400',
  moved: '',
} as const;
const WORD = { added: 'Added', removed: 'Removed', changed: 'Changed', moved: 'Moved' } as const;

function Marks({ segs, side }: { segs: Seg[]; side: Side }) {
  return (
    <>
      {segs.map((seg, i) => {
        if (seg.kind === 'same') return <span key={i}>{seg.text}</span>;
        if (seg.kind === 'del') {
          return side === 'now' ? (
            <del key={i} className="bg-destructive/10 line-through decoration-destructive/70">
              {seg.text}
            </del>
          ) : null;
        }
        return side === 'other' ? (
          <ins key={i} className="bg-emerald-500/15 underline decoration-emerald-600/70 underline-offset-2">
            {seg.text}
          </ins>
        ) : null;
      })}
    </>
  );
}

const None = ({ children = 'Not set' }: { children?: string }) => (
  <span className="italic text-muted-foreground">{children}</span>
);

const showOther = (v: unknown) =>
  v == null ? '' : typeof v === 'string' ? v : JSON.stringify(v);

function Lines({ lines, side }: { lines: LineChange[]; side: Side }) {
  const mine = lines.filter((l) => (side === 'now' ? l.kind !== 'ins' : l.kind !== 'del'));
  if (mine.length === 0) return <None>None</None>;
  return (
    <ul className="list-inside list-disc space-y-0.5">
      {mine.map((l, i) => (
        <li key={i}>
          {l.kind === 'change' ? (
            <Marks segs={l.segs ?? []} side={side} />
          ) : l.kind === 'same' ? (
            l.old
          ) : l.kind === 'del' ? (
            <del className="bg-destructive/10 line-through decoration-destructive/70">{l.old}</del>
          ) : (
            <ins className="bg-emerald-500/15 underline decoration-emerald-600/70 underline-offset-2">{l.new}</ins>
          )}
        </li>
      ))}
    </ul>
  );
}

function Value({ change, side }: { change: FieldChange; side: Side }) {
  const v = side === 'now' ? change.old : change.new;
  if (change.type === 'text') {
    const empty = typeof v !== 'string' || v.trim() === '';
    return empty ? <None /> : <span className="whitespace-pre-line"><Marks segs={change.words ?? []} side={side} /></span>;
  }
  if (change.type === 'lines') return <Lines lines={change.lines ?? []} side={side} />;
  if (change.type === 'bool') return v == null ? <None /> : <span>{v ? 'Yes' : 'No'}</span>;
  const text = showOther(v);
  return text ? <span className="whitespace-pre-line break-words">{text}</span> : <None />;
}

interface Words {
  /** The right side: "Proposed". */
  other: string;
  /** What to say where an entry is not in the other profile: "the proposal". */
  otherName: string;
}

// A sentence that is not about one side, like the grouping.
const Sentence = ({ change }: { change: FieldChange }) => (
  <p className="text-sm sm:col-span-2">{change.sentence}</p>
);

function Cell({ side, words, change }: { side: Side; words: Words; change: FieldChange }) {
  return (
    <div className="min-w-0 text-sm">
      <p className="text-xs font-medium text-muted-foreground">
        <span className="sm:hidden">{side === 'now' ? 'Now' : words.other}: </span>
        {change.label}
      </p>
      <div className="break-words">
        <Value change={change} side={side} />
      </div>
    </div>
  );
}

function ChangedFields({ changes, words }: { changes: FieldChange[]; words: Words }) {
  return (
    <div className="space-y-3">
      {changes.map((c) =>
        c.type === 'group' ? (
          <div key={c.field} className="grid gap-2 sm:grid-cols-2">
            <Sentence change={c} />
          </div>
        ) : (
          <div key={c.field} className="grid gap-x-6 gap-y-2 sm:grid-cols-2">
            <Cell side="now" words={words} change={c} />
            <Cell side="other" words={words} change={c} />
          </div>
        )
      )}
    </div>
  );
}

// An entry that is on one side only: its fields on that side, a sentence on the other.
function OneSided({ changes, side, words }: { changes: FieldChange[]; side: Side; words: Words }) {
  const absent = side === 'other' ? 'Not in your profile now.' : `Not in ${words.otherName}.`;
  const fields = (
    <div className="min-w-0 space-y-2">
      <p className="text-xs font-medium text-muted-foreground sm:hidden">{side === 'now' ? 'Now' : words.other}</p>
      {changes.map((c) =>
        c.type === 'group' ? (
          <p key={c.field} className="text-sm">
            {c.sentence}
          </p>
        ) : (
          <div key={c.field} className="text-sm">
            <p className="text-xs font-medium text-muted-foreground">{c.label}</p>
            <div className="break-words">
              <Value change={c} side={side === 'other' ? 'other' : 'now'} />
            </div>
          </div>
        )
      )}
    </div>
  );
  const gap = (
    <div className="min-w-0 text-sm">
      <p className="text-xs font-medium text-muted-foreground sm:hidden">{side === 'now' ? words.other : 'Now'}</p>
      <None>{absent}</None>
    </div>
  );
  return (
    <div className="grid gap-x-6 gap-y-2 sm:grid-cols-2">
      {side === 'now' ? fields : gap}
      {side === 'now' ? gap : fields}
    </div>
  );
}

// Which of several entries of one name this is.
function identText(ident: Ident, words: Words): string {
  if ('dates' in ident) return ident.dates;
  return `number ${ident.place} in ${ident.in === 'now' ? 'your profile now' : words.otherName}`;
}

function EntryRow({ row, diff, words }: { row: Row; diff: SectionDiff; words: Words }) {
  const entry = row.pair?.entry ?? row.removed!.entry;
  const changes = row.pair?.changes ?? row.removed!.changes;
  const name = diff.label(entry);
  const ident = row.pair?.ident ?? row.removed?.ident ?? null;
  const pair = row.pair;
  return (
    <li className="space-y-2 rounded-md border p-3" data-row={row.type}>
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="outline" className={TAG[row.type]}>
          {WORD[row.type]}
        </Badge>
        {row.type === 'changed' && row.pair?.moved && (
          <Badge variant="outline" className={TAG.moved}>
            Moved
          </Badge>
        )}
        <span className="text-sm font-medium">{name}</span>
        {ident && <span className="text-sm text-muted-foreground">({identText(ident, words)})</span>}
      </div>
      {row.type === 'added' && pair && (
        <p className="text-sm text-muted-foreground">
          Place {pair.newIndex + 1} of {diff.total} in {words.otherName}.
        </p>
      )}
      {row.type === 'changed' && pair?.moved && (
        <p className="text-sm text-muted-foreground">
          Also in another place in the list: {(pair.oldIndex ?? 0) + 1} now, {pair.newIndex + 1} in {words.otherName}.
        </p>
      )}
      {row.type === 'added' && <OneSided changes={changes} side="other" words={words} />}
      {row.type === 'removed' && <OneSided changes={changes} side="now" words={words} />}
      {row.type === 'changed' && <ChangedFields changes={changes} words={words} />}
      {row.type === 'moved' && (
        <p className="text-sm text-muted-foreground">
          Same entry, in another place in the list: {(row.pair!.oldIndex ?? 0) + 1} now, {row.pair!.newIndex + 1} in{' '}
          {words.otherName}.
        </p>
      )}
    </li>
  );
}

function SectionView({ diff, words }: { diff: SectionDiff; words: Words }) {
  const id = `diff-${diff.key}`;
  return (
    <section aria-labelledby={id} className="space-y-3">
      <h4 id={id} className="font-medium">
        {diff.title}
      </h4>
      <div className="hidden text-xs font-medium text-muted-foreground sm:grid sm:grid-cols-2 sm:gap-x-6" aria-hidden="true">
        <span>Now</span>
        <span>{words.other}</span>
      </div>
      {diff.kind === 'object' ? (
        <ChangedFields changes={diff.changes} words={words} />
      ) : (
        <>
          <ul className={cn('space-y-3')}>
            {rowsOf(diff).map((row, i) => (
              <EntryRow key={i} row={row} diff={diff} words={words} />
            ))}
          </ul>
          {diff.unchanged > 0 && (
            <p className="text-sm text-muted-foreground">
              {diff.unchanged} {plural(diff.noun, diff.unchanged)} unchanged
            </p>
          )}
        </>
      )}
    </section>
  );
}

/** Every section that differs, then one line naming those that do not. */
export function ProfileDiffView({ diff, other, otherName }: { diff: ProfileDiff } & Words) {
  const words = { other, otherName };
  return (
    <div className="space-y-6">
      {diff.sections.map((section) => (
        <SectionView key={section.key} diff={section} words={words} />
      ))}
      {diff.unchanged.length > 0 && diff.sections.length > 0 && (
        <p className="text-sm text-muted-foreground">Not changed: {diff.unchanged.join(', ')}.</p>
      )}
    </div>
  );
}
