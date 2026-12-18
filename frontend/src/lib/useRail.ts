import { useState } from 'react';

/** These desktop preferences are independent of the temporary mobile drawers. */
export function useRail(side: 'left' | 'right') {
  const key = `kh.rail.${side}`;
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem(key) === 'closed');
  const toggle = () => {
    setCollapsed(!collapsed);
    localStorage.setItem(key, collapsed ? 'open' : 'closed');
  };
  return { collapsed, toggle };
}
