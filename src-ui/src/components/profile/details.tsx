import type { Experience } from '@/types/api';

// An address read from documents by AI: only web addresses become links.
export function ProfileLink({ url }: { url: string }) {
  if (!/^https?:\/\//i.test(url)) return <>{url}</>;
  return (
    <a href={url} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">
      {url}
    </a>
  );
}

// What a position adds under its title: the description and the highlights.
export function Details({ exp }: { exp: Experience }) {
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
