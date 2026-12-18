import { useEffect, useState } from 'react';
import type { RefObject } from 'react';
import { captureSelection, type CapturedSelection } from '../lib/selection';
import { addFavorite, notifyFavoritesChanged } from '../lib/favorites';
import { useApp } from '../lib/app-context';
import { Button } from '@usememos/ui';
import { BookmarkIcon, CopyIcon } from './Icons';

interface Props {
  containerRef: RefObject<HTMLElement | null>;
  space: { id: string; name: string };
  doc: { path: string; title: string };
}

export default function SelectionPopover({ containerRef, space, doc }: Props) {
  const { toast } = useApp();
  const [capture, setCapture] = useState<CapturedSelection | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const root = containerRef.current;
    const touch = matchMedia('(pointer: coarse)');
    const onMenu = (event: MouseEvent) => {
      // Leave native menus available for links, non-text targets and unsupported selections.
      if (!touch.matches || !event.cancelable || !navigator.clipboard?.writeText) return;
      if ((event.target as Element).closest('a, button, img, input, textarea, video')) return;
      const current = captureSelection(root);
      if (current && current.quote.length <= 1500) event.preventDefault();
    };
    root?.addEventListener('contextmenu', onMenu);
    let timer: number | null = null;

    const evaluate = () => {
      const container = containerRef.current;
      const next = captureSelection(container);
      if (!next) {
        setCapture(null);
        return;
      }
      // Ignore selections that are only whitespace or very long (a whole page).
      if (next.quote.length > 1500) {
        setCapture(null);
        return;
      }
      setCapture(next);
    };

    const onPointerUp = () => {
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(evaluate, 30);
    };
    const onSelectionChange = () => {
      const selection = window.getSelection();
      if (!selection || selection.isCollapsed) {
        setCapture(null);
      } else if (touch.matches) {
        onPointerUp();
      }
    };
    const onScroll = () => touch.matches ? onPointerUp() : setCapture(null);

    document.addEventListener('pointerup', onPointerUp, { passive: true });
    document.addEventListener('keyup', onPointerUp);
    document.addEventListener('selectionchange', onSelectionChange);
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    return () => {
      if (timer !== null) window.clearTimeout(timer);
      root?.removeEventListener('contextmenu', onMenu);
      document.removeEventListener('pointerup', onPointerUp);
      document.removeEventListener('keyup', onPointerUp);
      document.removeEventListener('selectionchange', onSelectionChange);
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
    };
  }, [containerRef, doc.path]);

  if (!capture) return null;

  const width = 82;
  const left = Math.min(Math.max(8, capture.rect.left + capture.rect.width / 2 - width / 2), window.innerWidth - width - 8);
  const top = Math.max(8, capture.rect.top - 44);

  const save = async () => {
    if (saving) return;
    setSaving(true);
    try {
      const result = await addFavorite({
        quote: capture.quote,
        prefix: capture.prefix,
        suffix: capture.suffix,
        spaceId: space.id,
        spaceName: space.name,
        docPath: doc.path,
        docTitle: doc.title,
        anchor: capture.anchor,
        paragraphId: capture.paragraphId,
      });
      notifyFavoritesChanged();
      toast(result.duplicate ? '这段文字已经收藏过了' : '已收藏到本地浏览器', result.duplicate ? 'info' : 'success');
      window.getSelection()?.removeAllRanges();
      setCapture(null);
    } catch (err) {
      toast((err as Error).message || '收藏失败', 'error');
    } finally {
      setSaving(false);
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(window.getSelection()?.toString() || capture.quote);
      window.getSelection()?.removeAllRanges();
      toast('已复制', 'success');
    } catch {
      toast('无法访问剪贴板，请使用系统复制', 'error');
    }
  };

  return (
    <div className="selection-actions" style={{ left, top }} role="group" aria-label="选中文字"
      onPointerDown={event => event.preventDefault()}>
      {typeof navigator.clipboard?.writeText === "function" && (
        <Button className="selection-copy" variant="ghost" icon={<CopyIcon />} onClick={() => void copy()}>复制</Button>
      )}
      <Button className="selection-favorite" variant="primary" icon={<BookmarkIcon />} onClick={() => void save()}
        disabled={saving} title="收藏选中文字（仅保存在本浏览器）">收藏</Button>
    </div>
  );
}
