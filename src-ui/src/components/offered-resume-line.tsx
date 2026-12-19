import { Link } from 'react-router-dom';
import { useResumes } from '@/hooks/use-resumes';
import { offeredResumeWords } from '@/lib/made-from';

/**
 * What a portfolio dialog says about the general resume visitors can still download, when documents are
 * chosen. Nothing when there is no such resume or the list could not be loaded.
 */
export function OfferedResumeLine({ chosen }: { chosen: string[] | null }) {
  const { data: resumes } = useResumes();
  const offered = resumes?.find((r) => r.newest_general);
  const words = offered ? offeredResumeWords(offered.documents, chosen) : null;
  if (!words) return null;
  return (
    <p className="text-sm text-muted-foreground">
      {words} Make a new one under{' '}
      <Link to="/app/resumes" className="underline">
        Resumes
      </Link>
      .
    </p>
  );
}
