import { Button as ButtonPrimitive } from "@base-ui/react/button";
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import type {
  CookhouseCandidate,
  CookhouseCommand,
  CookhouseModel,
  CookhouseRun,
  CookhouseTask,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { CircleAlertIcon, XIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { Dialog, DialogPortal } from "~/components/ui/dialog";
import { formatDateTimeTimestamp, formatShortTimestamp } from "~/timestampFormat";
import styles from "./kitchen.module.css";

type Input<C = CookhouseCommand> = C extends CookhouseCommand
  ? Omit<C, "projectId" | "requestId">
  : never;

export type Send = (command: Input) => Promise<void>;

export function useSubmission() {
  const gt = useGT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(action: () => Promise<void>, done?: () => void) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (cause) {
      setBusy(false);
      setError(cause instanceof Error ? cause.message : gt`Something went wrong. Try again.`);
      return;
    }
    setBusy(false);
    done?.();
  }
  return { busy, error, submit };
}

export function KitchenButton({
  kind = "plain",
  title,
  ...props
}: ButtonPrimitive.Props & {
  kind?: "plain" | "primary" | "secondary" | "danger" | "launch" | "project" | "row";
}) {
  const button = (
    <ButtonPrimitive type="button" className={styles.button} data-kind={kind} {...props} />
  );
  return title ? (
    <Tooltip>
      <TooltipTrigger render={button} />
      <TooltipPopup>{title}</TooltipPopup>
    </Tooltip>
  ) : (
    button
  );
}

export function KitchenDialog({
  title,
  close,
  children,
  wide = false,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
  wide?: boolean;
}) {
  const gt = useGT();
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPortal>
        <DialogPrimitive.Backdrop className={styles.backdrop} />
        <DialogPrimitive.Viewport className={styles.viewport}>
          <DialogPrimitive.Popup className={styles.panel} data-wide={wide}>
            <div className={styles.panelHeading}>
              <DialogPrimitive.Title>{title}</DialogPrimitive.Title>
              <KitchenButton
                aria-label={gt({ context: "close the kitchen dialog" })`Close`}
                onClick={close}
              >
                <XIcon aria-hidden="true" />
              </KitchenButton>
            </div>
            <div className={styles.panelBody}>{children}</div>
          </DialogPrimitive.Popup>
        </DialogPrimitive.Viewport>
      </DialogPortal>
    </Dialog>
  );
}

export function Problem({ message }: { message: string | null }) {
  return message ? (
    <div className={styles.problem} role="alert">
      <CircleAlertIcon size={18} aria-hidden="true" />
      <span>{message}</span>
    </div>
  ) : null;
}

export function Stamp({ at, short = false }: { at: number; short?: boolean }) {
  const iso = new Date(at).toISOString();
  const full = formatDateTimeTimestamp(iso, "locale");
  return (
    <time dateTime={iso} aria-label={full}>
      {short ? formatShortTimestamp(iso, "locale") : full}
    </time>
  );
}

export function Status({
  status,
}: {
  status: CookhouseRun["status"] | CookhouseTask["status"] | "idle";
}) {
  const gt = useGT();
  const label = {
    idle: gt`Ready`,
    running: gt`Working`,
    queued: gt`Queued`,
    paused: gt`Paused`,
    waiting: gt`Waiting`,
    completed: gt`Completed`,
    blocked: gt`Blocked`,
    failed: gt`Failed`,
    cancelled: gt`Cancelled`,
  }[status];
  return (
    <span className={styles.status} data-status={status}>
      {label}
    </span>
  );
}

function modelKey(model: CookhouseModel | null) {
  return model ? JSON.stringify([model.instanceId, model.model]) : "";
}

export function ModelChoice({
  label,
  choices,
  value,
  onChange,
  disabled,
}: {
  label: string;
  choices: readonly CookhouseCandidate[];
  value: CookhouseModel | null;
  onChange: (selection: CookhouseModel | null) => void;
  disabled: boolean;
}) {
  const gt = useGT();
  const selected = modelKey(value);
  return (
    <label className={styles.field}>
      {label}
      <select
        value={selected}
        disabled={disabled}
        onChange={(event) => {
          const match = choices.find((choice) => modelKey(choice) === event.currentTarget.value);
          onChange(match ? { instanceId: match.instanceId, model: match.model } : null);
        }}
      >
        <option value="">
          <T>Automatic</T>
        </option>
        {value && !choices.some((choice) => modelKey(choice) === selected) && (
          <option value={selected} disabled>
            {gt`${{ model: value.model }} (unavailable)`}
          </option>
        )}
        {choices.map((choice) => (
          <option key={modelKey(choice)} value={modelKey(choice)} disabled={!choice.available}>
            {choice.label || choice.model}
            {!choice.available && ` (${choice.reason || gt`unavailable`})`}
          </option>
        ))}
      </select>
    </label>
  );
}
