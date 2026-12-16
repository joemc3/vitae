import { useEffect, useRef } from 'react';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { SECTION } from '@/components/profile/section-defs';
import { shownFields, type SectionKey } from '@/components/profile/form-model';
import { useProfileForms } from '@/contexts/profile-forms-context';

const fieldId = (section: SectionKey, name: string) => `${section}-${name}`;

// The one form of every section, built from the section's description. It stands in the card
// in place of the entry (or where a new one will go), not in a dialog.
export function EntryForm({
  section,
  heading,
}: {
  section: SectionKey;
  heading: string;
}) {
  const def = SECTION[section];
  const { forms, saving, change, cancel, submit } = useProfileForms();
  const f = forms[section]!;
  const busy = !!saving[section];
  const alertRef = useRef<HTMLDivElement>(null);
  const tailRef = useRef<HTMLDivElement>(null);
  const seen = useRef(f.problemsVersion);

  // After a refusal, focus goes to the first problem.
  useEffect(() => {
    if (f.problemsVersion === seen.current) return;
    seen.current = f.problemsVersion;
    const first = f.problems.find((p) => p.field);
    const target = first
      ? document.getElementById(fieldId(section, first.field!))
      : alertRef.current;
    target?.focus();
  }, [f.problemsVersion, f.problems, section]);

  // A message stands above Save, and comes into view when a new one arrives, so that the
  // button coming back never looks like nothing happened. jsdom has no scrollIntoView.
  const said = `${f.problemsVersion}|${f.notice}`;
  useEffect(() => {
    if (said !== '0|') tailRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [said]);

  const top = f.problems.filter((p) => !p.field);
  const messages = [...(f.notice ? [f.notice] : []), ...top.map((p) => p.msg)];

  return (
    <form
      aria-label={heading}
      noValidate
      className="space-y-3 rounded-md border bg-muted/30 p-3 sm:p-4"
      onSubmit={(e) => {
        e.preventDefault();
        void submit(section);
      }}
    >
      <h3 className="font-medium">{heading}</h3>
      {def.formNote && (
        <p className="text-sm text-muted-foreground">{def.formNote}</p>
      )}
      <fieldset disabled={busy} className="space-y-3">
        {shownFields(def).map(([name, spec]) => {
          const id = fieldId(section, name);
          const problem = f.problems.find((p) => p.field === name);
          const note = f.notes[name];
          const value = f.draft[name];
          const describedBy =
            [
              spec.hint && `${id}-hint`,
              problem && `${id}-error`,
              note !== undefined && `${id}-note`,
            ]
              .filter(Boolean)
              .join(' ') || undefined;
          const common = {
            id,
            'aria-invalid': problem ? true : undefined,
            'aria-describedby': describedBy,
          };
          if (spec.kind === 'bool') {
            return (
              <div key={name} className="flex items-center gap-2">
                <input
                  type="checkbox"
                  {...common}
                  checked={value === true}
                  onChange={(e) => change(section, name, e.target.checked)}
                  className="h-4 w-4"
                />
                <Label htmlFor={id}>{spec.label}</Label>
              </div>
            );
          }
          return (
            <div key={name} className="space-y-1">
              <Label htmlFor={id}>{spec.label}</Label>
              {spec.kind === 'text' ? (
                <Input
                  {...common}
                  value={String(value)}
                  disabled={name === 'end_date' && f.draft.current === true}
                  onChange={(e) => change(section, name, e.target.value)}
                />
              ) : (
                <Textarea
                  {...common}
                  value={String(value)}
                  rows={spec.kind === 'lines' ? 4 : 3}
                  onChange={(e) => change(section, name, e.target.value)}
                />
              )}
              {spec.hint && (
                <p id={`${id}-hint`} className="text-xs text-muted-foreground">
                  {spec.hint}
                </p>
              )}
              {problem && (
                <p id={`${id}-error`} className="text-sm text-destructive">
                  {problem.msg}
                </p>
              )}
              {note !== undefined && (
                <p id={`${id}-note`} className="text-xs text-muted-foreground">
                  Stored now: {note || 'nothing'}
                </p>
              )}
            </div>
          );
        })}
      </fieldset>
      <div ref={tailRef} className="space-y-3">
        {messages.length > 0 && (
          <Alert variant="destructive" ref={alertRef} tabIndex={-1}>
            <AlertDescription>
              {messages.map((m, i) => (
                <p key={i}>{m}</p>
              ))}
            </AlertDescription>
          </Alert>
        )}
        <div className="flex gap-2">
          <Button type="submit" disabled={busy}>
            {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {busy ? 'Saving...' : 'Save'}
          </Button>
          <Button
            type="button"
            variant="ghost"
            disabled={busy}
            onClick={() => cancel(section)}
          >
            Cancel
          </Button>
        </div>
      </div>
    </form>
  );
}
