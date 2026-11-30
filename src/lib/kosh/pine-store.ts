/** Saved Pine scripts. The library is not the same thing as a script currently on the chart. */

export type SavedPine = {
  id: string;
  name: string;
  source: string;
  updatedAt: string;
  inputs?: Record<string, number | boolean>;
};

export type PineDrop = { id: string; at: string };

const LIBRARY = "kosh-pine-library-v1";
const ACTIVE = "kosh-pine-active-v1";
const ACTIVE_AT = "kosh-pine-active-at-v1";
const DROPS = "kosh-pine-drops-v1";

function isScript(value: unknown): value is SavedPine {
  if (!value || typeof value !== "object") return false;
  const row = value as SavedPine;
  return typeof row.id === "string" && typeof row.name === "string" && typeof row.source === "string";
}

export function loadPineLibrary(read: (key: string) => string | null): SavedPine[] {
  try {
    const raw = JSON.parse(read(LIBRARY) || "[]") as unknown;
    if (!Array.isArray(raw)) return [];
    return raw.filter(isScript).slice(0, 40);
  } catch {
    return [];
  }
}

export function savePineLibrary(rows: SavedPine[], write: (key: string, value: string) => void) {
  write(LIBRARY, JSON.stringify(rows.slice(0, 40)));
}

export function loadPineActive(read: (key: string) => string | null): string[] {
  try {
    const raw = JSON.parse(read(ACTIVE) || "[]") as unknown;
    return Array.isArray(raw) ? raw.filter((id) => typeof id === "string").slice(0, 8) : [];
  } catch {
    return [];
  }
}

export function savePineActive(ids: string[], write: (key: string, value: string) => void) {
  write(ACTIVE, JSON.stringify(ids.slice(0, 8)));
}

export function loadPineActiveAt(read: (key: string) => string | null): number {
  const n = Number(read(ACTIVE_AT) || 0);
  return Number.isFinite(n) ? n : 0;
}

export function savePineActiveAt(at: number, write: (key: string, value: string) => void) {
  write(ACTIVE_AT, String(at || 0));
}

export function loadPineDrops(read: (key: string) => string | null): PineDrop[] {
  try {
    const raw = JSON.parse(read(DROPS) || "[]") as unknown;
    if (!Array.isArray(raw)) return [];
    return raw.filter((row): row is PineDrop => Boolean(row && typeof row.id === "string" && typeof row.at === "string")).slice(-80);
  } catch {
    return [];
  }
}

export function savePineDrops(rows: PineDrop[], write: (key: string, value: string) => void) {
  write(DROPS, JSON.stringify(rows.slice(-80)));
}

export function newPineId() {
  return `pine-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

export type PinePack = { scripts: SavedPine[]; active: string[]; activeAt: number; drops: PineDrop[] };

function later(a: string, b: string) {
  return a >= b;
}

/** Union by script id. A deletion wins only when it is newer than the saved edit. */
export function mergePine(local: PinePack, remote: PinePack): PinePack {
  const drops = new Map<string, string>();
  for (const drop of [...remote.drops, ...local.drops]) {
    const prev = drops.get(drop.id);
    if (!prev || later(drop.at, prev)) drops.set(drop.id, drop.at);
  }
  const map = new Map<string, SavedPine>();
  for (const row of [...remote.scripts, ...local.scripts]) {
    if (!row?.id) continue;
    const dropped = drops.get(row.id);
    if (dropped && later(dropped, row.updatedAt || "")) continue;
    const prev = map.get(row.id);
    if (!prev || later(row.updatedAt || "", prev.updatedAt || "")) map.set(row.id, row);
  }
  const scripts = [...map.values()].slice(0, 40);
  const ids = new Set(scripts.map((row) => row.id));
  const chosen = local.activeAt >= remote.activeAt ? local.active : remote.active;
  const active = chosen.filter((id) => ids.has(id)).slice(0, 8);
  return {
    scripts,
    active,
    activeAt: Math.max(local.activeAt || 0, remote.activeAt || 0),
    drops: [...drops].map(([id, at]) => ({ id, at })).slice(-80),
  };
}

export function readPinePack(read: (key: string) => string | null): PinePack {
  return {
    scripts: loadPineLibrary(read),
    active: loadPineActive(read),
    activeAt: loadPineActiveAt(read),
    drops: loadPineDrops(read),
  };
}

export function writePinePack(pack: PinePack, write: (key: string, value: string) => void) {
  savePineLibrary(pack.scripts, write);
  savePineActive(pack.active, write);
  savePineActiveAt(pack.activeAt, write);
  savePineDrops(pack.drops, write);
}

export function applyPineCloud(doc: { pineScripts?: SavedPine[]; pineActive?: string[]; pineActiveAt?: number; pineDrops?: PineDrop[] }) {
  if (typeof localStorage === "undefined" || !doc.pineScripts) return;
  writePinePack(
    {
      scripts: doc.pineScripts,
      active: doc.pineActive || [],
      activeAt: doc.pineActiveAt || 0,
      drops: doc.pineDrops || [],
    },
    (key, value) => localStorage.setItem(key, value),
  );
  window.dispatchEvent(new Event("kosh-pine-cloud"));
}
