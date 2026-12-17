/**
 * Ask-panel snapshot: closing the dialog keeps the question, the last answer and
 * the scroll position, so reopening resumes where the reader left off.
 */
import type { AskResult } from './types';

interface AskSnapshot {
  question: string;
  result: AskResult | null;
  error: string | null;
  scrollTop: number;
}

let snapshot: AskSnapshot = { question: '', result: null, error: null, scrollTop: 0 };

export function loadAskSnapshot(): AskSnapshot {
  return snapshot;
}

export function patchAskSnapshot(patch: Partial<AskSnapshot>): void {
  snapshot = { ...snapshot, ...patch };
}

export function resetAskSnapshot(): void {
  snapshot = { question: '', result: null, error: null, scrollTop: 0 };
}
