import { useEffect, useRef, useState } from 'react';
import type { TocEntry } from '../lib/types';

interface TocProps {
  entries: TocEntry[];
  depth: number;
  minDepth?: number;
  smoothScroll: boolean;
}

export default function Toc({ entries, depth, minDepth = 2, smoothScroll }: TocProps) {
  const visible = entries.filter((entry) => entry.depth >= minDepth && entry.depth <= depth && entry.text);
  const [active, setActive] = useState<string>('');
  const frame = useRef<number | null>(null);

  useEffect(() => {
    const headings = visible
      .map((entry) => document.getElementById(entry.id))
      .filter((el): el is HTMLElement => Boolean(el));
    if (headings.length === 0) return;

    const update = () => {
      const offset = 96;
      let current = headings[0]?.id ?? '';
      for (const heading of headings) {
        if (heading.getBoundingClientRect().top <= offset) current = heading.id;
      }
      setActive(current);
    };
    const onScroll = () => {
      if (frame.current !== null) return;
      frame.current = requestAnimationFrame(() => {
        frame.current = null;
        update();
      });
    };
    update();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      if (frame.current !== null) cancelAnimationFrame(frame.current);
    };
  }, [visible.map((v) => v.id).join('|')]);

  if (visible.length < 2) return null;

  return (
    <aside className="toc" aria-label="本页目录">
      <div className="toc-title">本页目录</div>
      <ul>
        {visible.map((entry) => (
          <li key={entry.id} className={`toc-depth-${entry.depth}`}>
            <a
              href={`#${encodeURIComponent(entry.id)}`}
              className={active === entry.id ? 'active' : undefined}
              onMouseDown={(event) => {
                // Do not move focus into the scrollable TOC: focus would make the
                // browser scroll this panel to the link, on top of our article scroll.
                event.preventDefault();
              }}
              onClick={(event) => {
                event.preventDefault();
                const el = document.getElementById(entry.id);
                if (!el) return;
                const top = el.getBoundingClientRect().top + window.scrollY - 84;
                window.scrollTo({ top, behavior: smoothScroll ? 'smooth' : 'auto' });
                window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}#${encodeURIComponent(entry.id)}`);
                setActive(entry.id);
                (event.currentTarget as HTMLElement).blur();
              }}
            >
              {entry.text}
            </a>
          </li>
        ))}
      </ul>
    </aside>
  );
}
