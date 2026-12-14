import type { ThreadSubagentOverviewRow } from "@t3tools/client-runtime/state/thread-subagents";
import type { ThreadId } from "@t3tools/contracts";

export function kitchenCrews(
  rows: readonly ThreadSubagentOverviewRow[],
): ReadonlyMap<string, readonly ThreadSubagentOverviewRow[]> {
  const crews = new Map<string, ThreadSubagentOverviewRow[]>();
  const byThread = new Map<ThreadId, ThreadSubagentOverviewRow[]>();

  // Overview rows arrive parent first. Keep descendants together across a settled intermediary.
  for (const row of rows) {
    let crew = byThread.get(row.parentThreadId);
    if (row.active) {
      if (crew) {
        crew.push(row);
      } else {
        crew = [];
        crews.set(row.key, crew);
      }
    }
    if (crew && row.childThreadId !== null) byThread.set(row.childThreadId, crew);
  }
  return crews;
}
