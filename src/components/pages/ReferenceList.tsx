import { ui } from '@/components/ui';
import type { Reference } from '@/server/references';

/** Authors as a reference list gives them: the first three, then "et al.". */
function authorLine(authors: string[]): string {
  return authors.length > 3 ? `${authors.slice(0, 3).join(', ')} et al.` : authors.join(', ');
}

/**
 * The pages here the page's text links to, numbered in the order they are first linked, as a paper's References are: a paper by its authors, title and venue; any other page by its name and kind.
 */
export function ReferenceList({ references }: { references: Reference[] }) {
  if (references.length === 0) return null;
  return (
    <section id="references">
      <h2 className={ui.backHeading}>References</h2>
      <ol className="space-y-1.5 text-[14px]">
        {references.map((ref, i) => {
          const authors = authorLine(ref.authors);
          const about = ref.kind === 'paper' ? ref.about : [ref.kindTitle, ref.about].filter(Boolean).join(', ');
          return (
            <li key={ref.shortId} className="flex gap-2">
              <span className="shrink-0 text-faint tabular-nums">[{i + 1}]</span>
              <span>
                {authors && `${authors.replace(/\.$/, '')}. `}
                <a href={ref.path} className="text-accent">
                  {ref.name}
                </a>
                {about && <span className="text-muted">. {about}.</span>}
              </span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
