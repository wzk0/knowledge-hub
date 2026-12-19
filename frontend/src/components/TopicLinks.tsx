import { Folder } from 'lucide-react';
import type { ReactNode } from 'react';
import { href } from '../lib/api';
import { useSite } from '../lib/app-context';
import { navigate } from '../lib/router';
import type { Topic } from '../lib/types';

export function TopicLink({ kind, name, children, className }: Topic & { children: ReactNode; className: string }) {
  const site = useSite();
  const url = href(`topics?${kind}=${encodeURIComponent(name)}`);
  if (!site.features.tags) return <span className={className}>{children}</span>;
  return (
    <a href={url} className={className} data-topic={kind} onClick={event => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
      event.preventDefault();
      navigate(url);
    }}>{children}</a>
  );
}

export function TopicBadges({ category, tags }: { category: string; tags: string[] }) {
  if (!category && !tags.length) return null;
  return (
    <div className="doc-tags">
      {category && (
        <TopicLink kind="category" name={category} className="tag category">
          <Folder size={14} aria-label="分类" />{category}
        </TopicLink>
      )}
      {tags.map(tag => <TopicLink key={tag} kind="tag" name={tag} className="tag">#{tag}</TopicLink>)}
    </div>
  );
}
