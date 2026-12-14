import { expect, it, vi } from "vite-plus/test";
import {
  DEFAULT_COOKHOUSE_POLICY,
  ProjectId,
  ProviderInstanceId,
  type CookhouseCandidate,
  type CookhouseSnapshot,
} from "@t3tools/contracts";
import { render } from "../../../test/render";
import { KitchenSettings } from "./KitchenSettings";

const candidates = ["A", "B"].map((name): CookhouseCandidate => ({
  instanceId: ProviderInstanceId.make("account" + name),
  provider: "demo",
  label: `Account ${name} · Model ${name}`,
  model: "model" + name,
  rank: 1,
  contextWindow: null,
  available: true,
  reason: null,
  isDefault: false,
}));
const profile = {
  coordinatorId: "head",
  policy: DEFAULT_COOKHOUSE_POLICY,
  memory: [],
  performance: [],
};
const snapshot: CookhouseSnapshot = {
  projectId: ProjectId.make("demo"),
  profile,
  revision: 0,
  run: null,
  history: [],
  providers: candidates,
};

it("saves a role pin, prevents exclusions from dropping it silently and resets the policy", async () => {
  const send = vi.fn(async () => {});
  const saved = vi.fn();
  await using screen = await render(
    <KitchenSettings
      policy={profile.policy}
      snapshot={snapshot}
      disabled={false}
      send={send}
      onSave={saved}
      onProviders={vi.fn()}
      onAdvanced={vi.fn()}
    />,
  );
  await screen.getByText("Choose providers and models by role").click();
  const reviewer = screen.getByRole("combobox", { name: "Independent reviewer" });
  await reviewer.selectOptions("Account B · Model B");
  await screen.getByText("Use only selected accounts").click();
  await screen.getByText("Account B (accountB)").click();
  const save = screen.getByRole("button", { name: "Save settings" });
  await expect.element(save).toBeDisabled();
  expect(screen.getByRole("alert").element().textContent).toContain("excluded account");
  await screen.getByText("Account B (accountB)").click();
  await screen.getByText("Account A (accountA)").click();
  await screen.getByRole("textbox", { name: "Pin another role by name" }).fill("Editor");
  await screen.getByRole("combobox", { name: "Editor" }).selectOptions("Account B · Model B");
  await save.click();
  const selection = { instanceId: "accountB", model: "modelB" };
  const expected = {
    ...profile.policy,
    allowedProviders: ["accountB"],
    overrides: [
      { role: "review", selection },
      { role: "Editor", selection },
    ],
  };
  await vi.waitFor(() => expect(saved).toHaveBeenCalledWith(expected));
  expect(send).toHaveBeenCalledWith({ action: "configure", policy: expected });
  await screen.getByRole("button", { name: "Restore defaults" }).click();
  await save.click();
  await vi.waitFor(() => expect(saved).toHaveBeenLastCalledWith(profile.policy));
});
it("browses only on request and remembers only the explicitly selected resource", async () => {
  const server = { id: "s", name: "library", host: "documents.example.com" };
  const resources = ["events.csv", "guide.md"].map((name) => ({
    id: name,
    name,
    server: "s",
    via: "library",
  }));
  const browse = vi.fn(async (id?: string) => ({
    servers: [server],
    resources: id ? resources : [],
  }));
  const send = vi.fn(async () => {});
  const saved = vi.fn();
  await using screen = await render(
    <KitchenSettings
      policy={profile.policy}
      snapshot={snapshot}
      disabled={false}
      send={send}
      onSave={saved}
      onProviders={vi.fn()}
      onAdvanced={vi.fn()}
      browseDocuments={browse}
    />,
  );
  await screen.getByText("Connected documents").click();
  expect(browse).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: "Find document servers" }).click();
  expect(browse).toHaveBeenCalledTimes(1);
  await screen.getByRole("button", { name: "library · documents.example.com" }).click();
  expect(browse).toHaveBeenLastCalledWith("s");
  await screen.getByText("library · events.csv").click();
  await screen.getByRole("button", { name: "Save settings" }).click();
  await vi.waitFor(() =>
    expect(saved).toHaveBeenCalledWith({ ...profile.policy, resources: [resources[0]] }),
  );
  expect(send).toHaveBeenCalledTimes(1);
});
