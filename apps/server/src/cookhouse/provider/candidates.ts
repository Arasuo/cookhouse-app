import {
  isProviderAvailable,
  isProviderTextGenerationCapable,
  type ModelSelection,
  type ProjectId,
  PROVIDER_DISPLAY_NAMES,
  type ProviderInstanceId,
  resolveProjectProviderInstanceEnabled,
  type ServerProvider,
  type ServerProviderModel,
  type ServerSettings,
  textGeneratorForSelection,
} from "@t3tools/contracts";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import { exhaustedUsageWindow, usesChatGptSharing } from "@t3tools/shared/usageLimits";

import {
  type ClaudeModelCatalog,
  resolveClaudeCatalogContextWindowTokens,
} from "../../provider/ClaudeModelCatalog.ts";
import { windowLimitsModel } from "../../provider/claudeUsageLimits.ts";

export interface Candidate {
  readonly instanceId: ProviderInstanceId;
  readonly provider: string;
  readonly model: string;
  readonly label: string;
  readonly isDefault: boolean;
  readonly rank: number;
  readonly contextWindow: number | null;
  readonly available: boolean;
  readonly reason: string | null;
}

const CLAUDE_PLANS = new Set([
  "pro",
  "team",
  "enterprise",
  "max",
  "maxplan",
  "max5",
  "max20",
  "ultra",
  // Claude's account snapshot can return the plan's display name without "Subscription".
  "claudepro",
  "claudeteam",
  "claudeenterprise",
  "claudemax",
  "claudemax5x",
  "claudemax20x",
  "claudeultra",
  "claudeprosubscription",
  "claudeteamsubscription",
  "claudeenterprisesubscription",
  "claudemaxsubscription",
  "claudemax5xsubscription",
  "claudemax20xsubscription",
]);

export function providerReason(
  settings: ServerSettings,
  projectId: ProjectId,
  snapshot: ServerProvider,
  instance: ProviderInstance | undefined,
): string | null {
  const { instanceId, driver, auth, usageLimits } = snapshot;
  if (textGeneratorForSelection(settings, instanceId)) {
    return "Select a subscription provider instance instead of an API text generator.";
  }
  if (!resolveProjectProviderInstanceEnabled(settings, projectId, instanceId)) {
    return "Enable this provider in the project settings.";
  }
  if (
    !instance ||
    !isProviderAvailable(snapshot) ||
    instance.instanceId !== instanceId ||
    instance.driverKind !== driver ||
    (settings.providerInstances[instanceId] &&
      settings.providerInstances[instanceId].driver !== driver)
  ) {
    return "This provider is unavailable or changed. Check its configuration and refresh it.";
  }
  if (!instance.enabled || !snapshot.enabled) return "Enable this provider and refresh it.";
  if (!snapshot.installed) return "Install the provider CLI and refresh it.";
  if (
    !instance.textGeneration.generateStructured ||
    !isProviderTextGenerationCapable(snapshot) ||
    (driver !== "codex" && driver !== "claudeAgent")
  ) {
    return "Select a Codex or Claude Code subscription that supports isolated text generation.";
  }
  if (auth.status !== "authenticated") return "Sign in to the provider and refresh it.";
  const subscribed =
    driver === "codex"
      ? auth.type === "chatgpt"
      : CLAUDE_PLANS.has(auth.type?.toLowerCase().replace(/[\s_-]+/g, "") ?? "");
  if (!subscribed || auth.endpoint) {
    return "Sign in with a ChatGPT or Claude subscription. API keys and custom endpoints are unsupported.";
  }
  if (
    snapshot.status !== "ready" ||
    snapshot.modelsRetained ||
    snapshot.unavailableReason ||
    snapshot.compatibilityAdvisory?.status === "broken" ||
    snapshot.compatibilityAdvisory?.status === "unsupported"
  ) {
    return "The provider is not ready. Check its CLI version and refresh the provider.";
  }
  if (usageLimits?.needsUsageAccess) return "Allow usage access and refresh this provider.";
  // T3's managed ChatGPT broker authenticates the subscription but exposes no usage API.
  if (
    usageLimits?.unavailable &&
    !(
      driver === "codex" &&
      usesChatGptSharing(snapshot) &&
      usageLimits.unavailable.reason === "unsupported"
    )
  ) {
    return "Subscription limits could not be verified. Refresh usage or select another subscription.";
  }
  if (
    usageLimits?.windows.length &&
    usageLimits.windows.every(
      (window) => window.id === "individual" || window.id === "monthly_spend",
    )
  ) {
    return "Only metered credits are available. Select a provider with an included allowance.";
  }
  return null;
}

export function modelReason(
  snapshot: ServerProvider,
  model: ServerProviderModel,
  catalog: ClaudeModelCatalog,
  now: number,
): string | null {
  if (model.supportsTextGeneration === false)
    return "Choose a model that supports text generation.";
  if (
    model.isCustom ||
    model.subProvider ||
    model.slug === "default" ||
    !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(model.slug) ||
    (snapshot.driver === "claudeAgent" &&
      !catalog.models.some(
        (entry) => entry.model.slug === model.slug && !entry.model.isCustom && !entry.apiModel,
      ))
  ) {
    return "Choose a named, first-party model from this provider's subscription catalog.";
  }
  const limits = snapshot.usageLimits;
  const scoped =
    snapshot.driver === "claudeAgent" && limits
      ? {
          ...snapshot,
          usageLimits: {
            ...limits,
            windows: limits.windows.filter(
              (window) => window.modelIds !== undefined || windowLimitsModel(window, model.slug),
            ),
          },
        }
      : snapshot;
  const exhausted = exhaustedUsageWindow(scoped, now, model.slug);
  if (exhausted) {
    return exhausted.resetsAt
      ? `Usage limit reached. Wait until ${exhausted.resetsAt} or select another subscription.`
      : "Usage limit reached. Wait for a reset or select another subscription.";
  }
  return null;
}

export function validSelection(
  provider: ServerProvider,
  model: ServerProviderModel,
  selection: ModelSelection,
): boolean {
  const seen = new Set<string>();
  for (const { id, value } of selection.options ?? []) {
    if (seen.has(id)) return false;
    seen.add(id);
    const allowed =
      provider.driver === "codex"
        ? id === "reasoningEffort"
        : id === "effort" || id === "thinking" || id === "contextWindow";
    const descriptor = model.capabilities?.optionDescriptors?.find((option) => option.id === id);
    if (!allowed || !descriptor || descriptor.role === "mode") return false;
    if (descriptor.type === "boolean") {
      if (id !== "thinking" || typeof value !== "boolean") return false;
    } else if (
      id === "thinking" ||
      !descriptor.options.some((choice) => choice.id === value) ||
      (typeof value === "string" && descriptor.promptInjectedValues?.includes(value))
    )
      return false;
  }
  return true;
}

const EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra", "persistent"];

function capacity(model: ServerProviderModel, context: number | undefined) {
  let effort = 0;
  let contextWindow = context ?? null;
  for (const descriptor of model.capabilities?.optionDescriptors ?? []) {
    if (descriptor.type === "boolean") {
      if (descriptor.id === "thinking") effort = Math.max(effort, 1);
    } else if (
      descriptor.role === "reasoning" ||
      descriptor.id === "reasoningEffort" ||
      descriptor.id === "effort"
    ) {
      for (const choice of descriptor.options) {
        effort = Math.max(effort, EFFORTS.indexOf(choice.id.toLowerCase()));
      }
    } else if (descriptor.id === "contextWindow" && contextWindow === null) {
      const value =
        descriptor.currentValue ?? descriptor.options.find((choice) => choice.isDefault)?.id;
      const match = /^(\d+)([km]?)$/i.exec(value ?? "");
      if (match) {
        const tokens =
          Number(match[1]) * (match[2] ? (match[2].toLowerCase() === "m" ? 1_000_000 : 1000) : 1);
        if (Number.isSafeInteger(tokens) && tokens > 0) contextWindow = tokens;
      }
    }
  }
  // Reasoning ceiling first, then usable context. Routing and tie-breaking belong to the caller.
  return {
    contextWindow,
    rank: effort * 100 + Math.min(99, Math.round((contextWindow ?? 0) / 16_000)),
  };
}

export function candidate(
  snapshot: ServerProvider,
  model: ServerProviderModel,
  catalog: ClaudeModelCatalog,
  reason: string | null,
): Candidate {
  const context =
    snapshot.driver === "claudeAgent"
      ? resolveClaudeCatalogContextWindowTokens(catalog, {
          instanceId: snapshot.instanceId,
          model: model.slug,
        })
      : undefined;
  const provider =
    snapshot.displayName ?? PROVIDER_DISPLAY_NAMES[snapshot.driver] ?? snapshot.driver;
  return {
    instanceId: snapshot.instanceId,
    provider: snapshot.driver,
    model: model.slug,
    label: `${provider} · ${model.name}`.replace(/[\p{Cc}\p{Cf}]/gu, " ").slice(0, 200),
    isDefault: model.isDefault === true,
    ...capacity(model, context),
    available: reason === null,
    reason,
  };
}
