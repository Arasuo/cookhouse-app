import { useAtomValue } from "@effect/atom-react";
import { collectLimitAccounts } from "@t3tools/shared/usageLimits";
import { msg, T, useGT, useMessages } from "gt-react";
import { GaugeIcon } from "lucide-react";

import { providerClients } from "~/components/settings/providerDriverMeta";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { LimitWindows } from "~/components/usage/UsageLimits";
import { useNowMinute } from "~/hooks/useNowMinute";
import { environmentPresentations } from "~/state/presentation";
import { cn } from "~/lib/utils";
import { KitchenButton } from "../ui/KitchenControls";
import kitchen from "../ui/kitchen.module.css";
import styles from "./ChefBoard.module.css";

function ProviderLimits() {
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  const accounts = collectLimitAccounts(presentations);
  const now = Date.parse(`${useNowMinute()}:00Z`);
  const m = useMessages();
  return (
    <div className={cn(kitchen.panel, styles.usage)}>
      <strong>{m(msg("Usage limits"))}</strong>
      {accounts.length === 0 && <p>{m(msg("No limits reported."))}</p>}
      {accounts.map((account) => {
        const provider = providerClients.get(account.driver)?.label ?? String(account.driver);
        const name = account.displayName || account.sourceLabel;
        return (
          <section key={account.key}>
            <strong>
              {provider}
              {name && !name.includes("@") && name.toLowerCase() !== provider.toLowerCase()
                ? ` · ${name}`
                : null}
            </strong>
            <LimitWindows
              compact
              driver={account.driver}
              accentColor={account.accentColor}
              windows={account.limits.windows}
              now={now}
            />
          </section>
        );
      })}
    </div>
  );
}

export function KitchenUsage() {
  const gt = useGT();
  const label = gt`Usage`;
  return (
    <Popover>
      <PopoverTrigger render={<KitchenButton kind="secondary" />} aria-label={label}>
        <GaugeIcon aria-hidden />
        <span className={styles.historyLabel}>
          <T>Usage</T>
        </span>
      </PopoverTrigger>
      <PopoverPopup align="end" padding="none" sideOffset={7} aria-label={label}>
        <ProviderLimits />
      </PopoverPopup>
    </Popover>
  );
}
