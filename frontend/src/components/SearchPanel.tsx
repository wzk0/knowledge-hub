import ClearInput from './ClearInput';
import { Button } from '@usememos/ui';
import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, startTransition } from 'react';
import { ApiError, api, encodePath } from '../lib/api';
import { goToJump } from '../lib/jump';
import { navigate } from '../lib/router';
import { useSite } from '../lib/app-context';
import type { SearchHit, SearchResponse } from '../lib/types';
import { loadRecent } from '../lib/recent';
import { CloseIcon, ArrowRight, ClockIcon, SearchIcon, SparklesIcon } from './Icons';

interface Props {
  initialQuery: string;
  onClose: () => void;
  onAsk: (question: string) => void;
}

export default function SearchPanel({ initialQuery, onClose, onAsk }: Props) {
  const site = useSite();
  const [query, setQuery] = useState(initialQuery);
  const [results, setResults] = useState<SearchResponse | null>(null);
  const [pending, setPending] = useState(false);
  const [slow, setSlow] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const recent = useMemo(() => loadRecent().slice(0, 5), []);

  // Defer the value that triggers network + list rendering: typing stays cheap
  // even when the previous result set is large.
  const deferredQuery = useDeferredValue(query);

  useEffect(() => {
    setQuery(initialQuery);
  }, [initialQuery]);

  useEffect(() => {
    const input = inputRef.current;
    input?.focus();
    if (initialQuery) input?.select();
  }, [initialQuery]);

  useEffect(() => {
    const q = deferredQuery.trim();
    if (!q) {
      setResults(null);
      setPending(false);
      return;
    }
    setPending(true);
    const timer = window.setTimeout(() => {
      const controller = new AbortController();
      abortRef.current?.abort();
      abortRef.current = controller;
      api
        .search(q, { limit: 20 })
        .then((data) => {
          if (controller.signal.aborted) return;
          startTransition(() => {
            setResults(data);
            setSelected(0);
            setError(null);
          });
        })
        .catch((err) => {
          if (controller.signal.aborted) return;
          setError(err instanceof ApiError ? err.message : '搜索失败');
        })
        .finally(() => {
          if (!controller.signal.aborted) setPending(false);
        });
    }, 150);
    return () => window.clearTimeout(timer);
  }, [deferredQuery]);

  // Avoid a spinner flash for fast queries.
  useEffect(() => {
    if (!pending) {
      setSlow(false);
      return;
    }
    const timer = window.setTimeout(() => setSlow(true), 220);
    return () => window.clearTimeout(timer);
  }, [pending]);

  const close = useCallback(() => {
    abortRef.current?.abort();
    onClose();
  }, [onClose]);

  const hits = results?.hits ?? [];

  const openHit = useCallback(
    (hit: SearchHit | undefined) => {
      if (!hit) return;
      close();
      goToJump({ pid: hit.pid, anchor: hit.anchor, query: results?.query }, `d/${encodePath(hit.path)}`);
    },
    [close, results?.query],
  );

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setSelected((value) => Math.min(value + 1, Math.max(0, hits.length - 1)));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setSelected((value) => Math.max(0, value - 1));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (hits[selected]) openHit(hits[selected]);
    }
  };

  // Only scroll the list for keyboard navigation, not on every mouse hover.
  const moveSelection = (index: number) => {
    setSelected(index);
    listRef.current?.querySelector<HTMLElement>(`[data-index="${index}"]`)?.scrollIntoView({ block: 'nearest' });
  };

  return (
    <>
        <div className="search-input-row">
          <SearchIcon />
          <input
            ref={inputRef}
            type="search"
            value={query}
            placeholder="搜索标题、正文、标签…"
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={onKeyDown}
            aria-label="搜索关键词"
            spellCheck={false}
            autoComplete="off"
          />
          {slow && <span className="spinner" />}
          {query && <ClearInput label="清除搜索内容" onClear={() => {
            abortRef.current?.abort();
            setQuery('');
            setResults(null);
            setError(null);
            inputRef.current?.focus();
          }} />}
          <Button variant="ghost" icon={<CloseIcon />} onClick={close} aria-label="关闭搜索" />

        </div>

        <div className="search-body" ref={listRef}>
          {error && <div className="notice error small">{error}</div>}

          {!query.trim() && (
            <div className="search-empty">
              {recent.length > 0 ? (
                <>
                  <div className="search-empty-title">
                    <ClockIcon /> 最近浏览
                  </div>
                  <ul className="recent-links">
                    {recent.map((visit) => (
                      <li key={`${visit.spaceId}:${visit.path}`}>
                        <button
                          type="button"
                          onClick={() => {
                            close();
                            navigate(`d/${encodePath(visit.path)}`);
                          }}
                        >
                          <span>{visit.title}</span>
                          <span className="muted">{visit.spaceName}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </>
              ) : (
                <p className="muted">输入关键词开始搜索。支持中文、标签、多关键词组合。</p>
              )}
            </div>
          )}

          {query.trim() && results && results.total === 0 && !pending && (
            <div className="search-empty">
              <p>没有找到“{query.trim()}”相关的内容。</p>
              {site.features.agent && (
                <Button icon={<SparklesIcon />} variant="neutral" type="button" className="btn ghost" onClick={() => onAsk(query.trim())}>
                  向知识库提问
                </Button>
              )}
            </div>
          )}

          {hits.length > 0 && (
            <>
              <div className="search-summary">
                <span>
                  {results?.total} 条结果 · {results?.took}ms{results?.partial ? ' · 部分关键词未命中' : ''}
                </span>

              </div>
              <ul className="search-results">
                {hits.map((hit, index) => (
                  <HitRow
                    key={`${hit.spaceId}:${hit.path}:${hit.pid ?? ''}`}
                    hit={hit}
                    index={index}
                    selected={index === selected}
                    onSelect={moveSelection}
                    onOpen={openHit}
                  />
                ))}
              </ul>
            </>
          )}
        </div>

        <div className="panel-foot">
          <span className="muted small">↑↓ 选择 · 回车打开 · Esc 关闭</span>
          <span className="spacer" />
          {site.features.agent && (
            <button type="button" className="linkish" onClick={() => onAsk(query.trim())}>
              <SparklesIcon /> 向知识库提问 <ArrowRight />
            </button>
          )}
        </div>
    </>
  );
}

const HitRow = memo(function HitRow({
  hit,
  index,
  selected,
  onSelect,
  onOpen,
}: {
  hit: SearchHit;
  index: number;
  selected: boolean;
  onSelect: (index: number) => void;
  onOpen: (hit: SearchHit) => void;
}) {
  return (
    <li>
      <button
        type="button"
        data-index={index}
        className={selected ? 'selected' : ''}
        onMouseEnter={() => onSelect(index)}
        onClick={() => onOpen(hit)}
      >
        <div className="hit-head">
          <span className="hit-title">{hit.title}</span>
          {hit.matchedFields.includes('title') && <span className="hit-field">标题</span>}
          {hit.matchedFields.includes('tags') && <span className="hit-field">标签</span>}
        </div>
        <div className="hit-snippet" dangerouslySetInnerHTML={{ __html: sanitizeSnippet(hit.snippet) }} />
        <div className="hit-path">
          {hit.path}
          {hit.anchor ? `#${hit.anchor}` : ''}
        </div>
      </button>
    </li>
  );
});

/** Snippets come from our own index and only ever contain <mark>. */
function sanitizeSnippet(html: string): string {
  return html.replace(/<(?!\/?mark>)[^>]*>/g, '');
}
