import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useStartProfile } from '@/hooks/use-start-profile';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

/** What the server says about a refused start: its sentence, or a plain one. */
function sentenceOf(error: unknown): string {
  const detail = (error as { response?: { data?: { detail?: unknown } } })?.response?.data?.detail;
  if (typeof detail === 'string') return detail;
  if (Array.isArray(detail)) {
    const msgs = detail.map((d) => (d as { msg?: unknown })?.msg).filter((m): m is string => typeof m === 'string');
    if (msgs.length) return msgs.join(' ');
  }
  return 'The profile could not be started. Try again.';
}

export function StartByHand() {
  const [name, setName] = useState('');
  const start = useStartProfile();
  return (
    <div className="mt-6 w-full max-w-md space-y-3 text-left">
      <form
        className="space-y-2"
        onSubmit={(e) => {
          e.preventDefault();
          start.mutate(name);
        }}
      >
        <Label htmlFor="start-name">Your name</Label>
        <div className="flex items-center gap-2">
          <Input
            id="start-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            autoComplete="name"
            disabled={start.isPending}
          />
          <Button type="submit" variant="outline" disabled={start.isPending}>
            {start.isPending ? 'Starting...' : 'Start by hand'}
          </Button>
        </div>
        {start.isError && (
          <p role="alert" className="text-sm text-destructive">
            {sentenceOf(start.error)}
          </p>
        )}
      </form>
      <p className="text-sm text-muted-foreground">
        With a model key, Vitae can read your uploaded documents and write the profile, tailor sites and
        resumes to a job posting, and change the profile from plain words. Without one, you fill in every
        section by hand, and you can still publish a portfolio. Add a key in{' '}
        <Link to="/app/settings" className="underline">
          Settings
        </Link>
        .
      </p>
    </div>
  );
}
