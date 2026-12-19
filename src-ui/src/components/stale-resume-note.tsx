import type { ResumeResponse } from '@/types/resume';

/** What the list and the resume's own page say about a resume older than the profile. */
export function StaleResumeNote({
  resume,
  className,
}: {
  resume: ResumeResponse;
  className?: string;
}) {
  if (resume.status !== 'ready' || !resume.stale) return null;
  return (
    <p className={className}>
      Made before your last profile change.
      {resume.on_portfolio && (
        <>
          {' '}
          Your portfolio still offers this PDF; make a new general resume to replace it.
        </>
      )}
    </p>
  );
}
