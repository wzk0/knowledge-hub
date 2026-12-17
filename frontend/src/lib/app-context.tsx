/** Shared React contexts (kept out of App.tsx to avoid circular imports). */
import { createContext, useContext } from 'react';
import type { SiteConfig } from './types';

export type ToastKind = 'info' | 'success' | 'error';

export interface AppContextValue {
  site: SiteConfig;
  /** Open the keyword search panel. */
  openSearch: (query?: string) => void;
  /** Open the "ask the knowledge base" panel. */
  openAsk: (question?: string) => void;
  closeSearch: () => void;
  openFavorites: () => void;
  navOpen: boolean;
  setNavOpen: (open: boolean) => void;
  toast: (message: string, kind?: ToastKind) => void;
}

export const AppContext = createContext<AppContextValue | null>(null);
export const SiteContext = createContext<SiteConfig | null>(null);

export function useApp(): AppContextValue {
  const value = useContext(AppContext);
  if (!value) throw new Error('AppContext missing');
  return value;
}

export function useSite(): SiteConfig {
  const site = useContext(SiteContext);
  if (!site) throw new Error('site not loaded');
  return site;
}
