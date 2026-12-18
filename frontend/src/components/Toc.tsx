import { PanelRightClose, PanelRightOpen } from 'lucide-react';
import { useRail } from '../lib/useRail';
import { createPortal } from 'react-dom';
import { Button, Drawer } from '@usememos/ui';
import { ListIcon } from './Icons';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { TocEntry } from '../lib/types';

interface TocProps {
  entries: TocEntry[];
  depth: number;
  minDepth?: number;
  smoothScroll: boolean;
}

/**
 * Right-hand outline.
 *
 * The page scroll and this panel's scroll are deliberately decoupled: while a
 * TOC link animates the article, the highlight stays on the clicked entry (it
 * does not flicker through every heading passed on the way), and the panel only
 * follows the active entry once scrolling has settled.
 */
export default function Toc({ entries, depth, minDepth = 2, smoothScroll }: TocProps) {
  const { collapsed, toggle } = useRail('right');
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useEffect(() => setSlot(document.getElementById('outline-slot')), []);
  const [open, setOpen] = useState(false);
  const target = useRef<TocEntry | null>(null);
  const visible = entries.filter((entry) => entry.depth >= minDepth && entry.depth <= depth && entry.text);
  const [active, setActive] = useState<string>('');
  const asideRef = useRef<HTMLElement | null>(null);
  const frame = useRef<number | null>(null);
  const settleTimer = useRef<number | null>(null);
  const followTimer = useRef<number | null>(null);
  const locked = useRef(false);
  const unlockTimer = useRef<number | null>(null);
  const activeRef = useRef('');

  useEffect(() => {
    activeRef.current = active;
  }, [active]);

  /** Bring the active link into view inside the panel, smoothly and only when needed. */
  const followActive = useCallback((behavior: ScrollBehavior = 'smooth') => {
    const aside = asideRef.current;
    if (!aside) return;
    const id = activeRef.current;
    if (!id) return;
    const link = aside.querySelector<HTMLElement>(`a[data-id="${CSS.escape(id)}"]`);
    if (!link) return;
    const asideRect = aside.getBoundingClientRect();
    const linkRect = link.getBoundingClientRect();
    const margin = 42;
    if (linkRect.top >= asideRect.top + margin && linkRect.bottom <= asideRect.bottom - margin) return;
    const target = aside.scrollTop + (linkRect.top - asideRect.top) - asideRect.height / 2 + linkRect.height / 2;
    aside.scrollTo({ top: Math.max(0, target), behavior });
  }, []);

  useEffect(() => {
    const headings = visible
      .map((entry) => document.getElementById(entry.id))
      .filter((el): el is HTMLElement => Boolean(el));
    if (headings.length === 0) return;

    const update = () => {
      if (locked.current) return;
      const offset = 96;
      let current = headings[0]?.id ?? '';
      for (const heading of headings) {
        if (heading.getBoundingClientRect().top <= offset) current = heading.id;
      }
      setActive(current);
    };

    const scheduleFollow = () => {
      if (followTimer.current !== null) window.clearTimeout(followTimer.current);
      followTimer.current = window.setTimeout(() => {
        followTimer.current = null;
        followActive(smoothScroll ? 'smooth' : 'auto');
      }, 280);
    };

    /** While a TOC link is animating the page, wait for movement to stop completely. */
    const onScroll = () => {
      if (locked.current) {
        if (unlockTimer.current !== null) window.clearTimeout(unlockTimer.current);
        unlockTimer.current = window.setTimeout(() => {
          unlockTimer.current = null;
          locked.current = false;
          update();
          followActive(smoothScroll ? 'smooth' : 'auto');
        }, 140);
        return;
      }
      if (settleTimer.current !== null) {
        window.clearTimeout(settleTimer.current);
        settleTimer.current = null;
      }
      if (frame.current !== null) return;
      frame.current = requestAnimationFrame(() => {
        frame.current = null;
        update();
        scheduleFollow();
      });
    };

    const onScrollEnd = () => {
      if (unlockTimer.current !== null) {
        window.clearTimeout(unlockTimer.current);
        unlockTimer.current = null;
      }
      if (locked.current) {
        locked.current = false;
        update();
        followActive(smoothScroll ? 'smooth' : 'auto');
        return;
      }
      if (settleTimer.current !== null) window.clearTimeout(settleTimer.current);
      settleTimer.current = window.setTimeout(() => {
        settleTimer.current = null;
        update();
        followActive(smoothScroll ? 'smooth' : 'auto');
      }, 80);
    };

    // A wheel/touch/key scroll takes over from the programmatic animation.
    const onManual = () => {
      locked.current = false;
      if (unlockTimer.current !== null) {
        window.clearTimeout(unlockTimer.current);
        unlockTimer.current = null;
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(event.key)) onManual();
    };

    update();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('scrollend', onScrollEnd as EventListener);
    window.addEventListener('wheel', onManual, { passive: true });
    window.addEventListener('touchstart', onManual, { passive: true });
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('scrollend', onScrollEnd as EventListener);
      window.removeEventListener('wheel', onManual);
      window.removeEventListener('touchstart', onManual);
      window.removeEventListener('keydown', onKey);
      if (frame.current !== null) cancelAnimationFrame(frame.current);
      if (settleTimer.current !== null) window.clearTimeout(settleTimer.current);
      if (unlockTimer.current !== null) window.clearTimeout(unlockTimer.current);
      if (followTimer.current !== null) window.clearTimeout(followTimer.current);
    };
  }, [visible.map((v) => v.id).join('|'), followActive, smoothScroll]);

  if (visible.length < 2) return null;

  const jump = (entry: TocEntry) => {
    const el = document.getElementById(entry.id);
    if (!el) return;
    setActive(entry.id);
    locked.current = true;
    const top = el.getBoundingClientRect().top + window.scrollY - 84;
    window.scrollTo({ top, behavior: smoothScroll ? 'smooth' : 'auto' });
    window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}#${encodeURIComponent(entry.id)}`);
    if (!smoothScroll) {
      locked.current = false;
      followActive('auto');
    }
  };

  const links = (mobile: boolean) => (
      <ul>
        {visible.map((entry) => (
          <li key={entry.id} className={`toc-depth-${entry.depth}`}>
            <a
              href={`#${encodeURIComponent(entry.id)}`}
              data-id={entry.id}
              className={active === entry.id ? 'active' : undefined}
              onMouseDown={(event) => event.preventDefault()}
              onClick={(event) => {
                event.preventDefault();
                if (mobile) {
                  target.current = entry;
                  setOpen(false);
                } else jump(entry);
                (event.currentTarget as HTMLElement).blur();
              }}
            >
              {entry.text}
            </a>
          </li>
        ))}
      </ul>
  );

  return (
    <>
      <aside id="page-rail" className="toc" aria-label="本页目录" data-closed={collapsed} ref={asideRef}>
        <div className="toc-title">
          本页目录
          <Button variant="ghost" icon={<PanelRightClose />} aria-label="收起本页目录" title="收起本页目录"
            aria-controls="page-rail" aria-expanded={!collapsed} onClick={toggle} />
        </div>
        {links(false)}
      </aside>
      {collapsed && slot && createPortal(
        <Button variant="ghost" className="restore-outline" icon={<PanelRightOpen />} aria-label="展开本页目录"
          title="展开本页目录" aria-controls="page-rail" aria-expanded={false} onClick={toggle} />,
        slot,
      )}
      <Drawer.Root side="bottom" open={open} onOpenChange={setOpen} onOpenChangeComplete={shown => {
        if (!shown && target.current) {
          jump(target.current);
          target.current = null;
        }
      }}>
        {slot && createPortal(
          <Drawer.Trigger render={<Button variant="ghost" className="outline-trigger" icon={<ListIcon />} aria-label="本页目录" />} />,
          slot,
        )}
        <Drawer.Popup closeLabel="关闭目录">
          <Drawer.Title>本页目录</Drawer.Title>
          <nav className="toc mobile-outline">{links(true)}</nav>
        </Drawer.Popup>
      </Drawer.Root>
    </>
  );
}
