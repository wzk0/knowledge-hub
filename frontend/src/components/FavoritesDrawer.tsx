import { Button } from '@usememos/ui';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useApp } from '../lib/app-context';
import type { Favorite } from '../lib/types';
import {
  buildExport,
  downloadJson,
  favoritesDb,
  filterFavorites,
  importFavorites,
  notifyFavoritesChanged,
  onFavoritesChanged,
  sortFavorites,
} from '../lib/favorites';
import { goToJump } from '../lib/jump';
import { BookmarkFilled, ClipboardCopyIcon, ClipboardPasteIcon, CloseIcon, DownloadIcon, LocateIcon, TrashIcon, UploadIcon } from './Icons';
import { decodeFavoritesFromClipboard, encodeFavoritesForClipboard } from '../lib/favoritesClipboard';
import { relativeDate } from '../lib/relativeDate';

export default function FavoritesDrawer({ onClose }: { onClose: () => void }) {
  const { toast } = useApp();
  const [items, setItems] = useState<Favorite[]>([]);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [loaded, setLoaded] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const [deleting, setDeleting] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const refresh = useCallback(async () => {
    try {
      const list = sortFavorites(await favoritesDb.all());
      setItems(list);
      setSelected((prev) => new Set([...prev].filter((id) => list.some((f) => f.id === id))));
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setLoaded(true);
    }
  }, [toast]);

  useEffect(() => {
    void refresh();
    return onFavoritesChanged(() => void refresh());
  }, [refresh]);

  const visible = useMemo(() => filterFavorites(items, { query }), [items, query]);
  // Copy/export follow the selection when there is one; otherwise everything.
  const targets = useMemo(
    () => (selected.size > 0 ? items.filter((favorite) => selected.has(favorite.id)) : items),
    [items, selected],
  );
  const scopeLabel = selected.size > 0 ? `选中的 ${targets.length} 条` : `全部 ${targets.length} 条`;

  const openFavorite = (favorite: Favorite) => {
    onClose();
    goToJump(
      {
        pid: favorite.paragraphId,
        anchor: favorite.anchor,
        favorite: {
          quote: favorite.quote,
          prefix: favorite.prefix,
          suffix: favorite.suffix,
          paragraphId: favorite.paragraphId,
          anchor: favorite.anchor,
        },
      },
      `d/${favorite.docPath.split('/').map(encodeURIComponent).join('/')}`,
    );
  };

  const remove = async (ids: string[], confirm = false) => {
    if (!ids.length || deleting) return;
    if (confirm && !window.confirm(`删除选中的 ${ids.length} 条收藏？此操作不可撤销。`)) return;
    setDeleting(true);
    try {
      await favoritesDb.removeMany(ids);
      const cards = listRef.current?.querySelectorAll<HTMLElement>('.favorite-card') ?? [];
      const removed = new Set(ids);
      const animations: Promise<unknown>[] = [];
      for (const card of cards) {
        if (!removed.has(card.dataset.id ?? '')) continue;
        card.style.height = card.offsetHeight + 'px';
        card.classList.add('leaving');
        animations.push(...card.getAnimations().map(animation => animation.finished));
      }
      await Promise.allSettled(animations);
      setItems(prev => prev.filter(item => !removed.has(item.id)));
      setSelected(prev => new Set([...prev].filter(id => !removed.has(id))));
      notifyFavoritesChanged();
      toast(ids.length === 1 ? '已删除收藏' : `已删除 ${ids.length} 条收藏`, 'info');
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setDeleting(false);
    }
  };

  const exportAll = () => {
    if (targets.length === 0) {
      toast('没有可导出的收藏', 'info');
      return;
    }
    const stamp = new Date().toISOString().slice(0, 10);
    downloadJson(`knowledge-hub-favorites-${stamp}.json`, buildExport(sortFavorites(targets)));
    toast(`已导出${scopeLabel}`, 'success');
  };

  const applyImport = async (text: string) => {
    const report = await importFavorites(text);
    if (report.added > 0) notifyFavoritesChanged();
    else await refresh();
    const parts = [`新增 ${report.added} 条`];
    if (report.duplicates) parts.push(`跳过重复 ${report.duplicates} 条`);
    if (report.invalid) parts.push(`忽略无效 ${report.invalid} 条`);
    if (report.errors.length) parts.push(report.errors.join('；'));
    toast(parts.join('，'), report.errors.length ? 'error' : 'success');
  };

  const importFile = async (file: File) => {
    try {
      await applyImport(await file.text());
    } catch (err) {
      toast(`导入失败：${(err as Error).message}`, 'error');
    } finally {
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const copyForClipboard = async () => {
    if (targets.length === 0) {
      toast('没有可复制的收藏', 'info');
      return;
    }
    try {
      const { payload } = await encodeFavoritesForClipboard(targets);
      await navigator.clipboard.writeText(payload);
      toast(`已复制${scopeLabel}（压缩编码 ${payload.length} 字符）`, 'success');
    } catch (err) {
      toast(`复制失败：${(err as Error).message}`, 'error');
    }
  };

  const pasteFromClipboard = async () => {
    try {
      const text = await navigator.clipboard.readText();
      const json = await decodeFavoritesFromClipboard(text);
      await applyImport(json);
    } catch (err) {
      toast(`粘贴导入失败：${(err as Error).message}`, 'error');
    }
  };

  const toggle = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <div className="drawer">
        <header className="drawer-head">
          <div className="drawer-title">
            <BookmarkFilled />
            <span>我的收藏</span>
            <span className="pill">{items.length}</span>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭收藏面板">
            <CloseIcon />
          </button>
        </header>

        <div className="drawer-toolbar">
          <input
            type="search"
            className="drawer-search"
            value={query}
            placeholder="搜索收藏内容、文档名或备注"
            onChange={(event) => setQuery(event.target.value)}
            aria-label="搜索收藏"
          />
        </div>

        <div className="drawer-actions">
          <Button icon={<ClipboardCopyIcon />} variant="neutral"
            type="button"
            className="btn ghost small"
            onClick={() => void copyForClipboard()}
            disabled={targets.length === 0}
            title={`复制${scopeLabel}到剪贴板（压缩编码）`}
          >
            复制
          </Button>
          <Button icon={<ClipboardPasteIcon />} variant="neutral" type="button" className="btn ghost small" onClick={() => void pasteFromClipboard()} title="从剪贴板读取压缩编码并导入">
            粘贴
          </Button>
          <Button icon={<DownloadIcon />} variant="neutral" type="button" className="btn ghost small" aria-label="导出 JSON" onClick={exportAll} disabled={targets.length === 0} title={`导出${scopeLabel}为 JSON`}>
            导出
          </Button>
          <Button icon={<UploadIcon />} variant="neutral" type="button" className="btn ghost small" title="导入 JSON" aria-label="导入 JSON" onClick={() => fileRef.current?.click()}>
            导入
          </Button>
          <input
            ref={fileRef}
            type="file"
            accept="application/json,.json"
            hidden
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) void importFile(file);
            }}
          />
          <div className="selection-row" aria-hidden={!selected.size} inert={!selected.size}>
            <div>
              <span>已选 {selected.size} 条</span>
              <span className="spacer" />
              <Button variant="ghost" size="sm" onClick={() => setSelected(new Set())}>取消选择</Button>
              <Button icon={<TrashIcon />} variant="danger" size="sm" disabled={deleting}
                onClick={() => void remove([...selected], true)}>删除</Button>
            </div>
          </div>
        </div>

        <div className="drawer-list" ref={listRef}>
          {!loaded && <div className="drawer-empty">加载中…</div>}
          {loaded && visible.length === 0 && (
            <div className="drawer-empty">
              <BookmarkFilled />
              <p>{items.length === 0 ? '还没有收藏' : '没有匹配的收藏'}</p>
              <p className="muted small">
                {items.length === 0
                  ? '在任意文档中选中文字，点击旁边的「收藏」按钮即可保存到这里。收藏只存在本浏览器，不会上传服务器。'
                  : '换个关键词或清除筛选条件试试。'}
              </p>
            </div>
          )}
          {visible.map((favorite) => (
            <article data-id={favorite.id} key={favorite.id} className={`favorite-card${selected.has(favorite.id) ? ' selected' : ''}`}>
              <div className="favorite-card-head">
                <label className="favorite-select">
                  <input
                    type="checkbox"
                    checked={selected.has(favorite.id)}
                    onChange={() => toggle(favorite.id)}
                    aria-label={`选择收藏：${favorite.quote.slice(0, 30)}`}
                  />
                </label>
                <button type="button" className="favorite-doc" onClick={() => openFavorite(favorite)} title={favorite.docPath}>
                  {favorite.docTitle}
                </button>

              </div>
              <blockquote
                className="favorite-quote"
                onClick={() => openFavorite(favorite)}
                title={`点击定位到原文\n\n…${favorite.prefix}【${favorite.quote}】${favorite.suffix}…`}
              >
                {favorite.quote}
              </blockquote>
              {favorite.note && <p className="favorite-note">{favorite.note}</p>}
              <div className="favorite-card-foot">
                <span className="muted small" title={new Date(favorite.createdAt).toLocaleString('zh-CN')}>
                  {relativeDate(favorite.createdAt)}
                </span>
                {favorite.paragraphId && <span className="muted small mono">{favorite.paragraphId}</span>}
                <span className="spacer" />
                <button type="button" className="icon-btn" onClick={() => openFavorite(favorite)} aria-label="定位到原文" title="定位到原文">
                  <LocateIcon />
                </button>
                <button type="button" className="icon-btn danger" disabled={deleting} onClick={() => void remove([favorite.id])} aria-label="删除收藏" title="删除收藏">
                  <TrashIcon />
                </button>
              </div>
            </article>
          ))}
        </div>

    </div>
  );
}
