import type { ThreadStructureVisibleTurnItem } from "@t3tools/client-runtime/state/models";

/** The id of the newest assistant message the chef wrote itself. */
export function latestChefMessageId(
  rows: ReadonlyArray<ThreadStructureVisibleTurnItem>,
): string | undefined {
  for (let index = rows.length - 1; index >= 0; index--) {
    const row = rows[index]!;
    if (row.visibility !== "inherited" && row.item.type === "assistant_message") {
      return row.item.id;
    }
  }
  return undefined;
}

export function chefFiles(rows: ReadonlyArray<ThreadStructureVisibleTurnItem>) {
  const files = new Set<string>();
  for (const { visibility, item } of rows) {
    if (visibility === "inherited" || item.type !== "file_change" || item.status !== "completed")
      continue;
    if (item.changes?.length) {
      for (const change of item.changes) files.add(change.path);
    } else {
      files.add(item.fileName);
    }
  }
  return [...files];
}
