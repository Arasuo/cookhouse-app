import type { CookhouseCandidate, CookhouseModel, CookhousePolicy } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { useState } from "react";
import { Checkbox } from "~/components/ui/checkbox";
import { Input } from "~/components/ui/input";
import { ModelChoice } from "./KitchenControls";
import styles from "./kitchen.module.css";

type Accounts = CookhousePolicy["allowedProviders"];
type Overrides = CookhousePolicy["overrides"];

export function ModelPolicies({
  candidates,
  accounts,
  setAccounts,
  choices,
  overrides,
  setOverrides,
  disabled,
}: {
  candidates: readonly CookhouseCandidate[];
  accounts: Accounts;
  setAccounts: (accounts: Accounts) => void;
  choices: readonly CookhouseCandidate[];
  overrides: Overrides;
  setOverrides: (overrides: Overrides) => void;
  disabled: boolean;
}) {
  const gt = useGT();
  const [custom, setCustom] = useState("");
  const role = custom.trim();
  const available = [...new Set(candidates.map((candidate) => candidate.instanceId))];
  const all = [...new Set([...available, ...accounts])];
  const restricted = accounts.length > 0;
  const general = [
    { role: "coordinate", label: gt`Head chef` },
    { role: "work", label: gt`Department chefs` },
    { role: "assist", label: gt`Helping chefs` },
    { role: "review", label: gt`Independent reviewer` },
  ];
  const named = overrides
    .filter((entry) => !general.some((item) => item.role === entry.role))
    .map((item) => ({ role: item.role, label: item.role }));
  const roles = [...general, ...named];
  const exists = roles.some((item) => item.role.toLowerCase() === role.toLowerCase());
  const set = (name: string, selection: CookhouseModel | null) => {
    const others = overrides.filter((entry) => entry.role !== name);
    setOverrides(selection ? [...others, { role: name, selection }] : others);
  };
  return (
    <details className={styles.disclosure}>
      <summary>
        <T>Choose providers and models by role</T>
      </summary>
      <div className={styles.stack}>
        <label className={styles.toggle}>
          <Checkbox
            checked={restricted}
            onCheckedChange={(checked) => setAccounts(checked ? available.slice(0, 64) : [])}
            disabled={disabled || (!restricted && !available.length)}
          />
          <T>Use only selected accounts</T>
        </label>
        {restricted &&
          all.map((id) => {
            const candidate = candidates.find((item) => item.instanceId === id);
            const name = candidate?.label.split(" · ")[0];
            const selected = accounts.includes(id);
            return (
              <label className={styles.toggle} key={id}>
                <Checkbox
                  checked={selected}
                  disabled={disabled || (selected ? accounts.length === 1 : accounts.length >= 64)}
                  onCheckedChange={(checked) =>
                    setAccounts(
                      checked ? [...accounts, id] : accounts.filter((value) => value !== id),
                    )
                  }
                />
                {name && name !== id ? `${name} (${id})` : id}
              </label>
            );
          })}
        <p className={styles.hint}>
          <T>Pinned roles must use the exact model you choose. Select Automatic to remove a pin.</T>
        </p>
        {roles.map((item) => {
          const pin = overrides.find((entry) => entry.role === item.role);
          return (
            <ModelChoice
              key={item.role}
              label={item.label}
              value={pin?.selection ?? null}
              choices={choices}
              onChange={(value) => set(item.role, value)}
              disabled={disabled || (!pin && (overrides.length >= 50 || !choices.length))}
            />
          );
        })}
        {overrides.length < 50 && (
          <label className={styles.field}>
            <T>Pin another role by name</T>
            <Input
              nativeInput
              maxLength={120}
              placeholder={gt`Exact role name`}
              value={custom}
              disabled={disabled}
              onChange={(event) => setCustom(event.currentTarget.value)}
            />
          </label>
        )}
        {role && !exists && overrides.length < 50 && (
          <ModelChoice
            label={role}
            value={null}
            choices={choices}
            onChange={(value) => {
              if (value) {
                set(role, value);
                setCustom("");
              }
            }}
            disabled={disabled || !choices.length}
          />
        )}
      </div>
    </details>
  );
}
