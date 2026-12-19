import { Collapsible } from '@base-ui/react/collapsible';
import SidebarSection from '../memos/SidebarSection';
import { SIDEBAR_ROW_CLASSES, SIDEBAR_ROW_COUNT_RAIL_CLASSES, sidebarRowStateClasses, sidebarRowStateAttributes, SidebarRowIconSlot } from '../memos/SidebarRow';
import { Button } from '@usememos/ui';
import { useEffect, useState } from 'react';
import { navigate } from '../lib/router';
import type { TreeNode } from '../lib/types';
import { ChevronRight, DiagramIcon, ExpandCollapseIcon, FileIcon, FolderIcon, FolderOpenIcon, HistoryIcon, HomeIcon, MindmapIcon } from './Icons';
import { prefetchDoc } from '../lib/docCache';

interface SidebarProps {
  tree: TreeNode[];
  currentPath: string | null;
  defaultExpanded: boolean;
  onNavigate?: () => void;
}

function storageKey(): string {
  return 'kh.nav.collapsed';
}

function loadCollapsed(defaultExpanded: boolean, tree: TreeNode[]): Set<string> {
  try {
    const raw = localStorage.getItem(storageKey());
    if (raw) {
      const parsed = JSON.parse(raw) as unknown;
      return new Set(Array.isArray(parsed) ? parsed.map(String) : []);
    }
  } catch {
    /* fall through */
  }
  if (defaultExpanded) return new Set();
  const all = new Set<string>();
  const walk = (nodes: TreeNode[]) => {
    for (const node of nodes) {
      if (node.type === 'dir') {
        all.add(node.path);
        walk(node.children ?? []);
      }
    }
  };
  walk(tree);
  return all;
}

function ancestorsOf(path: string): string[] {
  const parts = path.split('/');
  const out: string[] = [];
  for (let i = 1; i < parts.length; i += 1) out.push(parts.slice(0, i).join('/'));
  return out;
}

/**
 * Document tree rendered as Memos sidebar sections: 28px rows, 6px radius, a 20px leading
 * slot, a count rail at the end, and one `current` fill for the open document.
 */
export default function Sidebar({ tree, currentPath, defaultExpanded, onNavigate }: SidebarProps) {
  const [collapsed, setCollapsed] = useState<Set<string>>(() => loadCollapsed(defaultExpanded, tree));

  // Expand the current document's ancestors whenever the route changes.
  useEffect(() => {
    if (!currentPath) return;
    setCollapsed((prev) => {
      const next = new Set(prev);
      let changed = false;
      for (const ancestor of ancestorsOf(currentPath)) if (next.delete(ancestor)) changed = true;
      if (!changed) return prev;
      localStorage.setItem(storageKey(), JSON.stringify([...next]));
      return next;
    });
  }, [currentPath]);

  const toggle = (path: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      localStorage.setItem(storageKey(), JSON.stringify([...next]));
      return next;
    });
  };

  const allPaths = new Set<string>();
  const collect = (nodes: TreeNode[]) => {
    for (const node of nodes) {
      if (node.type === 'dir') {
        allPaths.add(node.path);
        collect(node.children ?? []);
      }
    }
  };
  collect(tree);
  const toggleAll = () => {
    setCollapsed((prev) => {
      const next = prev.size < allPaths.size ? new Set(allPaths) : new Set<string>();
      localStorage.setItem(storageKey(), JSON.stringify([...next]));
      return next;
    });
  };

  const open = (path: string) => {
    navigate(`d/${path.split('/').map(encodeURIComponent).join('/')}`);
    onNavigate?.();
  };

  return (
    <SidebarSection label="目录" ariaLabel="文档目录" action={
      <Button size="sm" variant="ghost" icon={<ExpandCollapseIcon />} aria-label="全部展开或收起" title="全部展开 / 收起" onClick={toggleAll} />
    }>
        {tree.length === 0 && <p className="tree-empty">还没有文档</p>}
        {tree.map((node) => (
          <Node key={node.path} node={node} currentPath={currentPath} collapsed={collapsed} onToggle={toggle} onOpen={open} />
        ))}
    </SidebarSection>
  );
}

function Node(props: {
  node: TreeNode;
  currentPath: string | null;
  collapsed: Set<string>;
  onToggle: (path: string) => void;
  onOpen: (path: string) => void;
}) {
  const { node, currentPath, collapsed, onToggle, onOpen } = props;
  const only = node.children?.length === 1 ? node.children[0] : undefined;
  const leaf = node.type === 'doc' ? node :
    only?.type === 'doc' && /^(readme|index)\.(md|markdown)$/i.test(only.name) ? only : null;
  const expanded = !collapsed.has(node.path);
  const selected = leaf?.path === currentPath;
  const state = selected ? 'checked' : 'idle';
  const Icon = node.type === 'dir' ? (expanded && !leaf ? FolderOpenIcon : FolderIcon)
    : /^(readme|index)\./i.test(node.name) ? HomeIcon
    : /^changelog\./i.test(node.name) ? HistoryIcon
    : node.hasMindmap ? MindmapIcon : node.hasDiagram ? DiagramIcon : FileIcon;
  const preload = () => { if (leaf) prefetchDoc(leaf.path); };
  return (
    <>
      <button type="button" className={`side-row ${SIDEBAR_ROW_CLASSES} ${sidebarRowStateClasses(state)}`}
        {...sidebarRowStateAttributes(state)}
        title={node.title} aria-current={selected ? 'page' : undefined}
        aria-expanded={leaf ? undefined : expanded}
        onMouseEnter={preload} onFocus={preload}
        onClick={() => leaf ? onOpen(leaf.path) : onToggle(node.path)}>
        <span className="flex w-3 shrink-0 items-center justify-center" aria-hidden="true">
          {!leaf && <ChevronRight className={`mu-icon-sm transition-transform ${expanded ? 'rotate-90' : ''}`} />}
        </span>
        <SidebarRowIconSlot icon={Icon} />
        <span data-sidebar-label className="min-w-0 flex-1 truncate text-start">{node.title}</span>
        {node.childCount != null && <span className={SIDEBAR_ROW_COUNT_RAIL_CLASSES}>{node.childCount}</span>}
      </button>
      {!leaf && (
        <Collapsible.Root open={expanded} className="tree-branch">
          <Collapsible.Panel className="side-children flex flex-col gap-0.5">
          {node.children?.map((child) => <Node key={child.path} {...props} node={child} />)}
        </Collapsible.Panel>
        </Collapsible.Root>
      )}
    </>
  );
}
