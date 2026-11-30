import { useMemo } from "react";

declare const __KOSH_BUILD_TIME__: string;
declare const __KOSH_BUILD_COMMIT__: string;

export function BuildStamp() {
  const buildDate = useMemo(() => new Date(__KOSH_BUILD_TIME__), []);
  const valid = Number.isFinite(buildDate.getTime());
  const parts = valid
    ? new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Kolkata",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      }).formatToParts(buildDate)
    : [];
  const get = (type: string) => parts.find((part) => part.type === type)?.value || "00";
  const version = valid
    ? `v${get("year")}.${get("month")}.${get("day")}-${get("hour")}${get("minute")}`
    : "v-build-unknown";
  const timestamp = valid
    ? buildDate.toLocaleString("en-IN", {
        timeZone: "Asia/Kolkata",
        dateStyle: "medium",
        timeStyle: "short",
      }) + " IST"
    : "Build time unavailable";
  const commit = __KOSH_BUILD_COMMIT__ || "unknown";

  return (
    <button
      type="button"
      aria-label={`Kosh build ${version}, ${timestamp}, commit ${commit}`}
      title={`Build: ${timestamp}\nVersion: ${version}\nCommit: ${commit}`}
      className="fixed bottom-2 right-2 z-[80] rounded px-1.5 py-0.5 font-mono text-[9px] text-muted/60 transition hover:bg-surface hover:text-muted focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
    >
      KOSH · {version} · {commit}
    </button>
  );
}
