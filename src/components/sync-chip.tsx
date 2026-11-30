import { requestSyncNow } from "@/lib/kosh/sync-bus";
import type { SyncState } from "@/lib/kosh/sync-status";
import { useSyncStatus } from "@/lib/kosh/sync-status";
import { cn } from "@/lib/utils";

const LABEL: Record<SyncState, string> = {
  local: "On this device",
  pending: "Changes pending",
  syncing: "Syncing",
  conflict: "Merging",
  synced: "Synced",
  offline: "Offline",
  failed: "Sync failed",
  attention: "Needs attention",
};

export function SyncChip() {
  const status = useSyncStatus();
  if (status.state === "local") return null;
  const busy = status.state === "syncing" || status.state === "conflict";
  const when = status.state === "synced" && status.at ? rel(status.at) : "";
  return (
    <span className="inline-flex shrink-0 items-center gap-1">
      <button
        type="button"
        className="h-7 rounded-sm bg-surface px-2 text-[11px] text-fg shadow-[var(--shadow-border)] disabled:opacity-60"
        onClick={() => requestSyncNow()}
        disabled={busy}
      >
        Sync now
      </button>
      <span
        title={status.detail}
        className={cn(
          "text-[11px]",
          status.state === "attention" || status.state === "offline" || status.state === "failed" ? "text-warn" : "text-subtle",
        )}
      >
        {LABEL[status.state]}
        {when ? ` ${when}` : ""}
      </span>
    </span>
  );
}

function rel(at: number) {
  const s = Math.max(0, Math.round((Date.now() - at) / 1000));
  if (s < 10) return "just now";
  if (s < 60) return `${s}s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  return `${Math.round(m / 60)}h ago`;
}
