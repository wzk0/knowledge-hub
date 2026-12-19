import { Folder, Library } from 'lucide-react';
import { href } from '../lib/api';
import { useSite } from '../lib/app-context';
import { relativeDate } from '../lib/relativeDate';
import { navigate } from '../lib/router';
import type { TopicDoc } from '../lib/types';
import { MEMO_CARD_BASE_CLASSES, MEMO_TIME_CONTROL_CLASSES } from '../memos/constants';
import { TopicBadges, TopicLink } from './TopicLinks';

export default function DocCards({ docs }: { docs: TopicDoc[] }) {
  const site = useSite();
  return (
    <div className="memo-list">
      {docs.map(doc => {
        const parent = doc.path.includes('/') ? doc.path.split('/')[0] : '';
        const label = parent ? parent.replace(/^\d+[\s._-]+/, '') : site.space.name || site.app.name;
        const url = href(`d/${doc.path.split('/').map(encodeURIComponent).join('/')}`);
        return (
          <article key={doc.path} className={`${MEMO_CARD_BASE_CLASSES} memo-card`}>
            <div className="flex w-full items-center gap-2 mu-caption text-mu-text-secondary">
              {site.ui.showTags && doc.category ? (
                <TopicLink kind="category" name={doc.category} className="memo-category">
                  <span className="memo-avatar"><Folder size={15} aria-label="分类" /></span>
                  <span className="truncate mu-label-sm">{doc.category}</span>
                </TopicLink>
              ) : (
                <>
                  <span className="memo-avatar">{parent ? <Folder size={15} /> : <Library size={15} />}</span>
                  <span className="truncate mu-label-sm">{label}</span>
                </>
              )}
              <span className={MEMO_TIME_CONTROL_CLASSES}>{relativeDate(doc.updatedAt)}</span>
            </div>
            <h3 className="mu-heading">
              <a className="memo-link" href={url} onClick={event => {
                if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
                event.preventDefault();
                navigate(url);
              }}>{doc.title}</a>
            </h3>
            {doc.description && <p className="mu-body text-mu-text-secondary">{doc.description}</p>}
            {site.ui.showTags && <TopicBadges category="" tags={doc.tags} />}
          </article>
        );
      })}
    </div>
  );
}
