import { useEffect, useRef, useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Separator } from '@/components/ui/separator';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { EntryForm } from '@/components/profile/entry-form';
import { Details } from '@/components/profile/details';
import { SECTION } from '@/components/profile/section-defs';
import { listOf, sameEntry, type Entry, type SectionKey } from '@/components/profile/form-model';
import { dateRange, joinParts } from '@/components/profile/format';
import { useProfileForms } from '@/contexts/profile-forms-context';
import { useSynthesis } from '@/contexts/synthesis-context';

// A value no other entry has. At most 64 characters, as the server allows.
function newGroupId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

// "Acme" and " ACME  " are the same name; anything else is shown.
function sameName(a?: unknown, b?: unknown): boolean {
  const flat = (v: unknown) => (typeof v === 'string' ? v : '').trim().replace(/\s+/g, ' ').toLowerCase();
  return flat(a) === flat(b);
}

const str = (v: unknown) => (typeof v === 'string' ? v : '');
const quiet = 'h-auto px-1 py-0.5 text-xs font-normal text-muted-foreground';

interface Controls {
  /** More buttons for the same row. */
  children?: React.ReactNode;
  label: string;
  /** Names the move buttons when it is a whole company that moves. */
  moveLabel?: string;
  off: boolean;
  onEdit?: () => void;
  onRemove?: () => void;
  onUp?: () => void;
  onDown?: () => void;
}

// Always visible, and named after the entry: a hover-only button does not exist on a phone or
// for a keyboard.
function Buttons({ label, moveLabel = label, off, onEdit, onRemove, onUp, onDown, children }: Controls) {
  return (
    <div className="mt-1 flex flex-wrap items-center gap-1">
      {onEdit && (
        <Button variant="ghost" size="sm" className={quiet} disabled={off} aria-label={`Edit ${label}`} onClick={onEdit}>
          Edit
        </Button>
      )}
      {onRemove && (
        <Button variant="ghost" size="sm" className={quiet} disabled={off} aria-label={`Remove ${label}`} onClick={onRemove}>
          Remove
        </Button>
      )}
      {onUp && (
        <Button variant="ghost" size="sm" className={quiet} disabled={off} aria-label={`Move ${moveLabel} up`} onClick={onUp}>
          Move up
        </Button>
      )}
      {onDown && (
        <Button variant="ghost" size="sm" className={quiet} disabled={off} aria-label={`Move ${moveLabel} down`} onClick={onDown}>
          Move down
        </Button>
      )}
      {children}
    </div>
  );
}

export function ProfileSection({
  section,
  data,
  groups,
}: {
  section: SectionKey;
  /** The stored section: an object for basics, else a list. */
  data: unknown;
  /** Work only, from the server: indexes into the list, companies in the order to show. */
  groups?: number[][];
}) {
  const def = SECTION[section];
  const { forms, saving, actionError, openEdit, openAdd, act } = useProfileForms();
  const { synthesizing } = useSynthesis();
  // What the dialog was opened for: the list as drawn, so that a list that changed since ends in a 409.
  const [removing, setRemoving] = useState<{ index: number; label: string; base: Entry[] } | null>(null);
  const [choosing, setChoosing] = useState<number | null>(null);

  const form = forms[section];
  const errorRef = useRef<HTMLDivElement>(null);
  const off = !!form || !!saving[section] || synthesizing;
  const error = actionError[section];
  // A failed move, removal or grouping says so where it can be seen.
  useEffect(() => {
    if (error) errorRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [error]);

  if (def.kind === 'object') {
    const entry = (data ?? {}) as Entry;
    return (
      <Card>
        <CardHeader className="flex-row items-center justify-between space-y-0">
          <CardTitle className="text-lg">{def.title}</CardTitle>
          {!form && (
            <Button variant="outline" size="sm" disabled={off} aria-label="Edit basics" onClick={() => openEdit(section, null)}>
              Edit
            </Button>
          )}
        </CardHeader>
        <CardContent>{form ? <EntryForm section={section} heading="Edit basics" /> : def.view(entry)}</CardContent>
      </Card>
    );
  }

  const list = listOf(data);
  const valid =
    groups && groups.flat().length === list.length && groups.flat().every((i) => list[i] !== undefined);
  const blocks: number[][] = section === 'experience' && valid ? groups : list.map((_, i) => [i]);
  // As the server names a company: the first position shown that has a name.
  const nameOf = (g: number[]) => g.map((i) => str(list[i].company).trim()).find(Boolean) ?? '';

  // Only whole blocks move; inside a company the server orders by date. Each block keeps its
  // positions in their stored order.
  const move = (g: number, by: number) => {
    const order = blocks.map((b) => [...b].sort((x, y) => x - y));
    [order[g], order[g + by]] = [order[g + by], order[g]];
    const flat = order.flat();
    void act(section, list, flat.map((i) => list[i]));
  };
  const grouped = (changed: Set<number>) => {
    setChoosing(null);
    const id = newGroupId();
    void act(section, list, list.map((e, i) => (changed.has(i) ? { ...e, employer_group: id } : e)));
  };
  const addPosition = (g: number[]) => {
    const stored = [...g].sort((x, y) => x - y);
    const group = stored.map((i) => list[i].employer_group).find((v) => typeof v === 'string' && v);
    openAdd(section, { company: nameOf(g), ...(group ? { employer_group: group } : {}) }, stored[0] + 1);
  };

  // The entry being edited is found by what it was when the form opened, not by its old place:
  // the list may have been loaded again since. Not found: the form stands at the top.
  let editing: number | null = null;
  if (form?.mode === 'edit') {
    list.forEach((e, k) => {
      if (sameEntry(def, e, form.seed) && (editing === null || Math.abs(k - (form.index ?? 0)) < Math.abs(editing - (form.index ?? 0)))) {
        editing = k;
      }
    });
  }
  const orphan = form?.mode === 'edit' && editing === null;
  const editHeading = form?.mode === 'edit' ? `Edit ${def.label(form.seed)}` : '';
  const heading = (i: number | null) => (i === null ? `Add ${def.noun}` : editHeading);
  // Where a new entry's form stands: first, last, or after the block with the entry before it.
  const after = typeof form?.place === 'number' && form.mode === 'new' ? form.place - 1 : null;
  const afterBlock = after === null ? -1 : blocks.findIndex((b) => b.includes(after));
  const newAt =
    form?.mode !== 'new' ? null : form.place === 'first' ? 'top' : form.place === 'last' || afterBlock < 0 ? 'bottom' : afterBlock;
  const newForm = <EntryForm section={section} heading={heading(null)} />;

  const entryControls = (i: number, g: number, block: number[]): Controls => ({
    label: def.label(list[i]),
    off,
    onEdit: () => openEdit(section, i),
    onRemove: () => setRemoving({ index: i, label: def.label(list[i]), base: list }),
    ...(block.length === 1 && { onUp: g > 0 ? () => move(g, -1) : undefined, onDown: g < blocks.length - 1 ? () => move(g, 1) : undefined }),
  });

  const removed = removing;

  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between space-y-0">
        <CardTitle className="text-lg">{def.title}</CardTitle>
        <Button variant="outline" size="sm" disabled={off} aria-label={`Add ${def.noun}`} onClick={() => openAdd(section)}>
          Add
        </Button>
      </CardHeader>
      <CardContent className="space-y-4">
        {error && (
          <Alert variant="destructive" ref={errorRef}>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        {(newAt === 'top' || orphan) && (orphan ? <EntryForm section={section} heading={editHeading} /> : newForm)}
        {list.length === 0 && !form && <p className="text-sm text-muted-foreground">{def.empty}</p>}
        {blocks.map((block, g) => {
          const first = list[block[0]];
          const others = blocks.filter((_, k) => k !== g);
          const companyName = nameOf(block);
          const label = companyName || str(first.title) || 'this position';
          const single = block.length === 1;
          const isWork = section === 'experience';
          // Everything that is about the whole company, in one row with the moves.
          const companyActions = isWork && (
            <>
              <Button
                variant="ghost"
                size="sm"
                className={quiet}
                disabled={off}
                aria-label={`Add a position at ${companyName || label}`}
                onClick={() => addPosition(block)}
              >
                Add a position
              </Button>
              {others.length > 0 && (
                <Button
                  variant="ghost"
                  size="sm"
                  className={quiet}
                  disabled={off}
                  aria-expanded={choosing === g}
                  aria-label={`Group ${label} with another company`}
                  onClick={() => setChoosing(choosing === g ? null : g)}
                >
                  Group with ...
                </Button>
              )}
            </>
          );
          return (
            <div key={block[0]}>
              {g > 0 && <Separator className="mb-4" />}
              {single ? (
                editing === block[0] ? (
                  <EntryForm section={section} heading={heading(block[0])} />
                ) : (
                  <>
                    {def.view(first)}
                    <Buttons {...entryControls(block[0], g, block)}>{companyActions}</Buttons>
                  </>
                )
              ) : (
                <>
                  <p className="font-medium">{companyName || 'No company name'}</p>
                  <div className="mt-2 space-y-3 border-l pl-3">
                    {block.map((i) => {
                      const exp = list[i];
                      if (editing === i) return <EntryForm key={i} section={section} heading={heading(i)} />;
                      return (
                        <div key={i}>
                          <p className="text-sm font-medium">{str(exp.title)}</p>
                          <p className="text-sm text-muted-foreground">
                            {joinParts([
                              // Grouped by the server's rule, the names are one name in two spellings.
                              !exp.employer_group || sameName(exp.company, companyName) ? null : str(exp.company),
                              dateRange(str(exp.start_date), str(exp.end_date), exp.current === true),
                            ])}
                          </p>
                          <Details exp={exp} />
                          <Buttons {...entryControls(i, g, block)}>
                            <Button
                              variant="ghost"
                              size="sm"
                              className={quiet}
                              disabled={off}
                              aria-label={`Show ${str(exp.title) || str(exp.company) || 'position'} at ${label} separately`}
                              onClick={() => grouped(new Set([i]))}
                            >
                              Show separately
                            </Button>
                          </Buttons>
                        </div>
                      );
                    })}
                  </div>
                  <Buttons
                    label={label}
                    off={off}
                    onUp={g > 0 ? () => move(g, -1) : undefined}
                    onDown={g < blocks.length - 1 ? () => move(g, 1) : undefined}
                  >
                    {companyActions}
                  </Buttons>
                </>
              )}
              {newAt === g && newForm}
              {isWork && choosing === g && (
                <ul className="ml-2 mt-1 space-y-0.5">
                  {others.map((other) => (
                    <li key={other[0]}>
                      <Button
                        variant="ghost"
                        size="sm"
                        className={quiet}
                        disabled={off}
                        aria-label={`Group ${label} with ${nameOf(other) || 'a position without a company'}`}
                        onClick={() => grouped(new Set([...block, ...other]))}
                      >
                        {nameOf(other) || str(list[other[0]].title) || 'Position without a company'}
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          );
        })}
        {newAt === 'bottom' && newForm}
      </CardContent>

      <Dialog open={removed !== null} onOpenChange={(open) => !open && setRemoving(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{removed ? `Remove ${removed.label}?` : 'Remove'}</DialogTitle>
            <DialogDescription>
              It is taken out of your profile. Sites and resumes show the change when they are made again.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRemoving(null)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                const at = removing;
                setRemoving(null);
                if (at) void act(section, at.base, at.base.filter((_, i) => i !== at.index));
              }}
            >
              Remove
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
