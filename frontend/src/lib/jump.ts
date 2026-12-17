/**
 * Jump to a document location, whether the target document is already open
 * (in which case the reader is re-used instead of remounted) or not.
 */
import { navigate } from './router';

export interface JumpTarget {
  pid?: string | null;
  anchor?: string | null;
  query?: string;
  favorite?: { quote: string; prefix: string; suffix: string; paragraphId: string | null; anchor: string | null };
}

export function goToJump(target: JumpTarget, appPath?: string): void {
  window.__KH_JUMP__ = target;
  const targetPath = appPath;
  if (!targetPath) return;
  const url = new URL(targetPath, window.location.origin);
  if (url.pathname === window.location.pathname) {
    window.dispatchEvent(new Event('kh:jump'));
    return;
  }
  navigate(targetPath.startsWith('/') ? targetPath : appPath ?? targetPath);
}
