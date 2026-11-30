import { useEffect, useRef } from "react";
import { useCurrentUserState } from "@/lib/auth/use-current-user";
import { loadCloudState, saveCloudState } from "@/lib/kosh/cloud";
import { docFingerprint, mergeCloud, sanitizeForCloud, type CloudDoc } from "@/lib/kosh/cloud-state";
import { ackSave, beginSave, failSave } from "@/lib/kosh/outbox";
import { onSyncRequest } from "@/lib/kosh/sync-bus";
import { useSyncStatus } from "@/lib/kosh/sync-status";
import { useKosh } from "@/lib/store";

const VISIBLE_MS = 3000;
const HIDDEN_MS = 20000;

export function CloudBridge() {
  const { user, isPending } = useCurrentUserState();
  const applyCloud = useKosh((s) => s.applyCloud);
  const setSync = useSyncStatus((s) => s.set);
  const ready = useRef(false);
  const rev = useRef(0);
  const sent = useRef("");
  const timer = useRef<number>(0);
  const poll = useRef<number>(0);
  const saving = useRef(false);
  const again = useRef(false);
  const cycleRef = useRef<(manual: boolean) => void>(() => {});

  useEffect(() => {
    ready.current = false;
    if (isPending) return;
    if (!user) {
      setSync({ state: "local", detail: "On this device" });
      return;
    }
    let dead = false;

    async function push(doc: CloudDoc, base: number, depth = 0): Promise<boolean> {
      if (dead) return false;
      if (depth > 2) {
        setSync({ state: "failed", detail: "Sync failed after another device kept changing the account." });
        return false;
      }
      const fp = docFingerprint(doc);
      const pending = beginSave(fp);
      setSync({ state: depth ? "conflict" : "syncing", detail: depth ? "Merging the other device…" : "Saving…" });
      try {
        const saved = await saveCloudState({ data: { baseRev: base, doc: { ...doc, mutationId: pending.id } } });
        if (dead) return false;
        if (saved.ok) {
          ackSave(pending.id);
          rev.current = saved.rev;
          sent.current = fp;
          const over = doc.omitted && Object.values(doc.omitted).some((n) => (n || 0) > 0);
          setSync({
            state: over ? "attention" : "synced",
            detail: over ? "Part of this account is over the sync limit and was not uploaded." : "Synced",
            at: Date.now(),
          });
          return true;
        }
        if (saved.conflict && saved.doc) {
          setSync({ state: "conflict", detail: "Another device saved. Merging…" });
          ready.current = false;
          const merged = mergeCloud(sanitizeForCloud(useKosh.getState()), saved.doc as CloudDoc);
          applyCloud(merged.doc as Parameters<typeof applyCloud>[0]);
          rev.current = saved.rev;
          ready.current = true;
          return push(merged.doc, saved.rev, depth + 1);
        }
        failSave(pending.id);
        setSync({ state: "failed", detail: "The account did not acknowledge this save. It stays on this device." });
        return false;
      } catch {
        failSave(pending.id);
        if (!dead) setSync({ state: "offline", detail: "Offline — changes stay on this device until the next save." });
        return false;
      }
    }

    async function cycle(manual: boolean) {
      if (dead) return;
      if (saving.current) {
        again.current = true;
        return;
      }
      saving.current = true;
      try {
        setSync({ state: "syncing", detail: manual ? "Syncing now…" : "Checking the account…" });
        const remote = await loadCloudState({ data: { knownRev: manual ? 0 : rev.current } });
        if (dead) return;
        if (remote.unchanged) {
          const local = sanitizeForCloud(useKosh.getState());
          if (docFingerprint(local) !== sent.current) await push(local, rev.current);
          else setSync({ state: "synced", detail: "Synced", at: Date.now() });
          return;
        }
        ready.current = false;
        const local = sanitizeForCloud(useKosh.getState());
        const merged = mergeCloud(local, remote.doc as CloudDoc);
        applyCloud(merged.doc as Parameters<typeof applyCloud>[0]);
        rev.current = remote.rev || 0;
        ready.current = true;
        if (merged.dirty) await push(merged.doc, rev.current);
        else {
          sent.current = docFingerprint(merged.doc);
          setSync({ state: "synced", detail: "Synced", at: Date.now() });
        }
      } catch {
        if (!dead) setSync({ state: "offline", detail: "Could not reach the account copy." });
      } finally {
        saving.current = false;
        if (again.current && !dead) {
          again.current = false;
          void cycle(true);
        }
      }
    }

    cycleRef.current = (manual) => {
      void cycle(manual);
    };

    function arm() {
      window.clearInterval(poll.current);
      const ms = document.visibilityState === "visible" ? VISIBLE_MS : HIDDEN_MS;
      poll.current = window.setInterval(() => {
        if (ready.current) cycleRef.current(false);
      }, ms);
    }

    setSync({ state: "syncing", detail: "Opening the account copy…" });
    void cycle(true).finally(() => {
      if (dead) return;
      ready.current = true;
      arm();
    });

    const stop = onSyncRequest(() => {
      if (ready.current) cycleRef.current(true);
    });
    function onFocus() {
      if (ready.current) cycleRef.current(false);
    }
    document.addEventListener("visibilitychange", arm);
    window.addEventListener("focus", onFocus);
    window.addEventListener("online", onFocus);

    return () => {
      dead = true;
      ready.current = false;
      window.clearInterval(poll.current);
      stop();
      document.removeEventListener("visibilitychange", arm);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("online", onFocus);
    };
  }, [user, isPending, applyCloud, setSync]);

  useEffect(() => {
    if (!user) return;
    return useKosh.subscribe(() => {
      if (!ready.current) return;
      window.clearTimeout(timer.current);
      setSync({ state: "pending", detail: "Changes pending" });
      timer.current = window.setTimeout(() => cycleRef.current(false), 700);
    });
  }, [user, setSync]);

  return null;
}
