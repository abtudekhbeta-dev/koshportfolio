/** One signal for Sync now. CloudBridge is the only listener that writes. */

type SyncFn = () => void;

const listeners = new Set<SyncFn>();

export function requestSyncNow() {
  for (const fn of listeners) fn();
}

export function onSyncRequest(fn: SyncFn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
