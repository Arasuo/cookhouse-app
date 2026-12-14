import {
  COOKHOUSE_REFERENCE_BYTE_LIMIT,
  COOKHOUSE_REFERENCE_FILE_LIMIT,
  type CookhouseReferenceInput,
  type CookhouseResource,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { PaperclipIcon, XIcon } from "lucide-react";
import { useRef, useState } from "react";
import { Checkbox } from "~/components/ui/checkbox";
import { formatBytes } from "~/lib/formatBytes";
import { KitchenButton, Problem } from "./KitchenControls";
import styles from "./kitchen.module.css";

type Attachment = CookhouseReferenceInput & { bytes: number };

async function readTextFiles(files: readonly File[]): Promise<Attachment[] | null> {
  const next: Attachment[] = [];
  try {
    for (const file of files) {
      const content = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
      if (!content.trim() || content.includes("\0")) return null;
      next.push({ name: file.name.trim().normalize("NFC"), content, bytes: file.size });
    }
  } catch {
    return null;
  }
  return next;
}

export function useReferences(resources: readonly CookhouseResource[] = []) {
  const gt = useGT();
  const [items, setItems] = useState<readonly Attachment[]>([]);
  const [grant, setGrant] = useState<string | null>(null);
  const selection = JSON.stringify(resources.map((item) => item.id));
  const allowWeb = grant === selection;
  const setAllowWeb = (enabled: boolean) => setGrant(enabled ? selection : null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const inFlight = useRef(false);

  async function add(files: readonly File[]) {
    if (!files.length || inFlight.current) return;
    setError(null);
    const size =
      items.reduce((bytes, item) => bytes + item.bytes, 0) +
      files.reduce((bytes, file) => bytes + file.size, 0);
    if (
      files.length + items.length > COOKHOUSE_REFERENCE_FILE_LIMIT ||
      size > COOKHOUSE_REFERENCE_BYTE_LIMIT
    ) {
      setError(gt`Attach up to four text files, 256 KB in total.`);
      return;
    }
    const names = new Set(items.map((item) => item.name.toLowerCase()));
    for (const file of files) {
      const name = file.name.trim().normalize("NFC");
      if (
        !name ||
        name.length > 160 ||
        name.startsWith(".") ||
        /[\\/]/.test(name) ||
        names.has(name.toLowerCase())
      ) {
        setError(gt`Choose files with different, visible names under 161 characters.`);
        return;
      }
      names.add(name.toLowerCase());
    }
    inFlight.current = true;
    setLoading(true);
    const next = await readTextFiles(files);
    inFlight.current = false;
    setLoading(false);
    if (next) {
      setItems((current) => [...current, ...next]);
      setAllowWeb(false);
    } else {
      setError(gt`Choose a nonempty UTF-8 text file, such as a brief, CSV or JSON file.`);
    }
  }
  function remove(name: string) {
    setItems(items.filter((item) => item.name !== name));
    setError(null);
  }
  return { items, resources, allowWeb, setAllowWeb, add, remove, error, loading };
}

type Selection = ReturnType<typeof useReferences>;

export function AddFiles({ selection, disabled }: { selection: Selection; disabled: boolean }) {
  const gt = useGT();
  const picker = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={picker}
        type="file"
        aria-label={gt`Attach text or data files`}
        hidden
        multiple
        disabled={disabled}
        onChange={(event) => {
          const files = Array.from(event.currentTarget.files ?? []);
          event.currentTarget.value = "";
          void selection.add(files);
        }}
      />
      <KitchenButton
        title={gt`Attach text or data files`}
        aria-label={gt`Attach text or data files`}
        disabled={
          disabled || selection.loading || selection.items.length >= COOKHOUSE_REFERENCE_FILE_LIMIT
        }
        onClick={() => picker.current?.click()}
      >
        <PaperclipIcon aria-hidden="true" />
      </KitchenButton>
    </>
  );
}

export function References({
  selection,
  disabled,
  research,
}: {
  selection: Selection;
  disabled: boolean;
  research: boolean;
}) {
  const gt = useGT();
  const { items, resources, allowWeb, setAllowWeb, loading, error, remove } = selection;
  return (
    <>
      {(items.length > 0 || resources.length > 0) && (
        <div className={styles.attachments}>
          <ul className="flex flex-wrap gap-1">
            {items.map((item) => (
              <li key={item.name} className="max-w-full">
                <KitchenButton
                  title={gt`Remove ${{ file: item.name }}`}
                  aria-label={gt`Remove ${{ file: item.name }}`}
                  disabled={disabled || loading}
                  onClick={() => remove(item.name)}
                >
                  <span className="truncate">
                    <bdi>{item.name}</bdi>
                  </span>
                  <small>{formatBytes(item.bytes)}</small>
                  <XIcon aria-hidden="true" />
                </KitchenButton>
              </li>
            ))}
          </ul>
          {resources.length > 0 && (
            <p className={styles.hint}>
              <T>Chefs can read connected documents for this project.</T>{" "}
              <bdi>{resources.map((item) => item.name).join(" · ")}</bdi>
            </p>
          )}
          {items.length > 0 && (
            <p className={styles.hint}>
              <T>
                These files go to the selected model providers and stay with this idea. Remove
                secrets before starting.
              </T>
            </p>
          )}
          {research && (
            <label className={styles.toggle}>
              <Checkbox
                checked={allowWeb}
                onCheckedChange={setAllowWeb}
                disabled={disabled || loading}
              />
              <T>Also allow public web research for this idea</T>
            </label>
          )}
        </div>
      )}
      <Problem message={error} />
    </>
  );
}
