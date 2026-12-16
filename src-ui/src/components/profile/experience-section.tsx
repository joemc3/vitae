import { useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Separator } from '@/components/ui/separator';
import { useSaveSection } from '@/hooks/use-profile-sections';
import { dateRange, joinParts } from '@/components/profile/format';
import type { Experience } from '@/types/api';

// A value no other entry has. At most 64 characters, as the server allows.
function newGroupId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

// "Acme" and " ACME  " are the same name; anything else is shown.
function sameName(a?: string | null, b?: string | null): boolean {
  const flat = (v?: string | null) => (v ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
  return flat(a) === flat(b);
}

function Details({ exp }: { exp: Experience }) {
  return (
    <>
      {exp.description && <p className="mt-1 text-sm">{exp.description}</p>}
      {exp.highlights && exp.highlights.length > 0 && (
        <ul className="mt-1 list-inside list-disc text-sm">
          {exp.highlights.map((h, j) => (
            <li key={j}>{h}</li>
          ))}
        </ul>
      )}
    </>
  );
}

const quiet = 'h-auto px-1 py-0.5 text-xs font-normal text-muted-foreground';

function saveFailure(err: unknown): string {
  const response = (err as { response?: { status?: number; data?: { detail?: unknown } } })?.response;
  if (!response) {
    return 'The change was not confirmed: the server did not answer. The profile was loaded again, so what you see is what is stored.';
  }
  const detail = response.data?.detail;
  if (typeof detail === 'string') {
    return response.status === 409 ? `${detail} The profile was loaded again.` : detail;
  }
  return 'The change could not be saved.';
}

export function ExperienceSection({
  experience,
  groups,
}: {
  experience: Experience[];
  /** From the server: indexes into `experience`. Missing from an older API: a flat list. */
  groups?: number[][];
}) {
  const save = useSaveSection<Experience[]>('experience');
  const [failure, setFailure] = useState('');
  const [choosing, setChoosing] = useState<number | null>(null);

  const valid =
    groups &&
    groups.flat().length === experience.length &&
    groups.flat().every((i) => experience[i] !== undefined);
  const shown = valid ? groups : experience.map((_, i) => [i]);
  const nameOf = (g: number[]) => experience[g[0]].company ?? '';

  // `base` is the list as loaded; only employer_group of the entries concerned changes.
  const apply = (changed: Set<number>) => {
    setFailure('');
    setChoosing(null);
    const id = newGroupId();
    const value = experience.map((e, i) => (changed.has(i) ? { ...e, employer_group: id } : e));
    save.mutate({ base: experience, value }, { onError: (err) => setFailure(saveFailure(err)) });
  };

  const busy = save.isPending;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-lg">Experience</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {failure && (
          <Alert variant="destructive">
            <AlertDescription>{failure}</AlertDescription>
          </Alert>
        )}
        {shown.map((group, g) => {
          const first = experience[group[0]];
          const others = shown.filter((_, k) => k !== g);
          const companyName = nameOf(group);
          const label = companyName || first.title || 'this position';
          return (
            <div key={group[0]}>
              {g > 0 && <Separator className="mb-4" />}
              {group.length === 1 ? (
                <>
                  <p className="font-medium">{first.title}</p>
                  <p className="text-sm text-muted-foreground">
                    {joinParts([first.company, dateRange(first.start_date, first.end_date, first.current)])}
                  </p>
                  <Details exp={first} />
                </>
              ) : (
                <>
                  <p className="font-medium">{companyName}</p>
                  <div className="mt-2 space-y-3 border-l pl-3">
                    {group.map((i) => {
                      const exp = experience[i];
                      const name = exp.title || exp.company || 'position';
                      return (
                        <div key={i}>
                          <p className="text-sm font-medium">{exp.title}</p>
                          <p className="text-sm text-muted-foreground">
                            {joinParts([
                              // Grouped by the server's rule, the names are one name in two spellings.
                              !exp.employer_group || sameName(exp.company, first.company) ? null : exp.company,
                              dateRange(exp.start_date, exp.end_date, exp.current),
                            ])}
                          </p>
                          <Details exp={exp} />
                          <Button
                            variant="ghost"
                            size="sm"
                            className={quiet}
                            disabled={busy}
                            aria-label={`Show ${name} at ${label} separately`}
                            onClick={() => apply(new Set([i]))}
                          >
                            Show separately
                          </Button>
                        </div>
                      );
                    })}
                  </div>
                </>
              )}
              {others.length > 0 && (
                <div className="mt-1">
                  <Button
                    variant="ghost"
                    size="sm"
                    className={quiet}
                    disabled={busy}
                    aria-expanded={choosing === g}
                    aria-label={`Group ${label} with another company`}
                    onClick={() => setChoosing(choosing === g ? null : g)}
                  >
                    Group with ...
                  </Button>
                  {choosing === g && (
                    <ul className="ml-2 mt-1 space-y-0.5">
                      {others.map((other) => (
                        <li key={other[0]}>
                          <Button
                            variant="ghost"
                            size="sm"
                            className={quiet}
                            disabled={busy}
                            aria-label={`Group ${label} with ${nameOf(other) || 'a position without a company'}`}
                            onClick={() => apply(new Set([...group, ...other]))}
                          >
                            {nameOf(other) || experience[other[0]].title || 'Position without a company'}
                          </Button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </CardContent>
    </Card>
  );
}
