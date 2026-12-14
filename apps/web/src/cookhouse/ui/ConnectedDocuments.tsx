import type { CookhouseCatalog, CookhouseResource } from "@t3tools/contracts";
import { T } from "gt-react";
import { useState } from "react";
import { Checkbox } from "~/components/ui/checkbox";
import { KitchenButton, Problem, useSubmission } from "./KitchenControls";
import styles from "./kitchen.module.css";

export type BrowseDocuments = (server?: string) => Promise<CookhouseCatalog>;

export function ConnectedDocuments({
  browse,
  selected,
  onChange,
}: {
  browse: BrowseDocuments | undefined;
  selected: readonly CookhouseResource[];
  onChange: (items: readonly CookhouseResource[]) => void;
}) {
  const [catalog, setCatalog] = useState<CookhouseCatalog | null>(null);
  const [opened, setOpened] = useState<string | null>(null);
  const { submit, busy, error } = useSubmission();
  const open = (server?: string) => {
    if (!browse) return;
    void submit(async () => {
      const next = await browse(server);
      setCatalog(next);
      setOpened(server ?? null);
    });
  };
  const choices = [
    ...selected,
    ...(catalog?.resources ?? []).filter(
      (item) => !selected.some((granted) => granted.id === item.id),
    ),
  ];
  return (
    <details className={styles.disclosure}>
      <summary>
        <T>Connected documents</T>
        {selected.length > 0 && ` (${selected.length})`}
      </summary>
      <p className={styles.hint}>
        <T>
          Allow chefs to read up to four documents for this project. A copy of each document they
          use goes to the selected models and stays with the idea. Removing access stops future
          reads.
        </T>
      </p>
      {browse && (
        <div className={styles.actions}>
          <KitchenButton disabled={busy} onClick={() => open()}>
            <T>Find document servers</T>
          </KitchenButton>
          {catalog?.servers.map((item) => (
            <KitchenButton
              key={item.id}
              kind={opened === item.id ? "secondary" : "plain"}
              disabled={busy}
              onClick={() => open(item.id)}
            >
              <bdi>
                {item.name} · {item.host}
              </bdi>
            </KitchenButton>
          ))}
        </div>
      )}
      {catalog?.servers.length === 0 && (
        <p className={styles.hint}>
          <T>Connect an HTTP MCP server in Settings → Tools to browse its text documents.</T>
        </p>
      )}
      {opened && !catalog?.resources.length && (
        <p className={styles.hint}>
          <T>This server lists no supported text documents.</T>
        </p>
      )}
      <Problem message={error} />
      {busy && (
        <p className={styles.hint} role="status">
          <T>Loading documents…</T>
        </p>
      )}
      <div className={styles.resourceList}>
        {choices.map((item) => {
          const checked = selected.some((entry) => entry.id === item.id);
          return (
            <label className={styles.toggle} key={item.id}>
              <Checkbox
                checked={checked}
                disabled={!checked && selected.length >= 4}
                onCheckedChange={(value) =>
                  onChange(
                    value ? [...selected, item] : selected.filter((entry) => entry.id !== item.id),
                  )
                }
              />
              <bdi>
                {item.via} · {item.name}
              </bdi>
            </label>
          );
        })}
      </div>
    </details>
  );
}
