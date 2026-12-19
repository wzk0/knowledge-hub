import { FileText, Folder } from 'lucide-react';
import { useEffect } from 'react';
import { docHref, href } from '../lib/api';
import { useSite } from '../lib/app-context';
import { navigate } from '../lib/router';
import type { TreeNode } from '../lib/types';
import { MEMO_CARD_BASE_CLASSES } from '../memos/constants';

export function directoryTrail(nodes: TreeNode[], path: string): TreeNode[] {
  const trail: TreeNode[] = [];
  for (const name of path.split('/')) {
    const dir = nodes.find(node => node.type === 'dir' && node.name === name);
    if (!dir) return [];
    trail.push(dir);
    nodes = dir.children ?? [];
  }
  return trail;
}

export default function Directory({ trail }: { trail: TreeNode[] }) {
  const site = useSite();
  const dir = trail[trail.length - 1]!;
  useEffect(() => {
    document.title = `${dir.title} · ${site.app.title}`;
    window.scrollTo(0, 0);
  }, [dir, site.app.title]);

  return (
    <div className="page directory">
      {site.ui.showBreadcrumbs && (
        <nav className="breadcrumbs" aria-label="位置">
          <a href={href('')} onClick={follow}>首页</a>
          {trail.map(node => (
            <span key={node.path} className="crumb">
              <span className="crumb-sep" aria-hidden="true">/</span>
              {node === dir ? <span aria-current="page">{node.title}</span> :
                <a href={docHref(node.path)} onClick={follow}>{node.title}</a>}
            </span>
          ))}
        </nav>
      )}
      <header className="topics-title">
        <Folder size={20} /><h1 className="mu-heading">{dir.title}</h1>
        <span className="muted small">{dir.childCount} 篇文档</span>
      </header>
      <div className="memo-list">
        {dir.children?.map(node => (
          <a key={node.path} href={docHref(node.path)} onClick={follow}
            className={`${MEMO_CARD_BASE_CLASSES} memo-card`} data-entry={node.type}>
            <div className="flex w-full items-center gap-2">
              {node.type === 'dir' ? <Folder size={16} /> : <FileText size={16} />}
              <span className="min-w-0 flex-1 mu-label">{node.title}</span>
              {node.type === 'dir' && <span className="muted small">{node.childCount} 篇</span>}
            </div>
            {node.description && <p className="mu-body text-mu-text-secondary">{node.description}</p>}
          </a>
        ))}
      </div>
    </div>
  );
}

function follow(event: React.MouseEvent<HTMLAnchorElement>) {
  if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  navigate(event.currentTarget.href);
}
