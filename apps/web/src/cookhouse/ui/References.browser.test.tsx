import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import "~/index.css";
import { render } from "../../../test/render";
import { KitchenWorkspace, type KitchenWorkspaceProps } from "./KitchenWorkspace";

function kitchen() {
  const submit = vi.fn<KitchenWorkspaceProps["onCommand"]>(async () => {});
  return {
    submit,
    element: (
      <KitchenWorkspace
        snapshot={null}
        projects={[]}
        projectId={null}
        connected
        canOperate
        canExport
        loading={false}
        error={null}
        onProject={vi.fn()}
        onHistory={vi.fn()}
        onCommand={submit}
        onFile={vi.fn()}
        onDownload={vi.fn()}
        onExport={vi.fn(async () => "")}
        onAdvanced={vi.fn()}
        onProviders={vi.fn()}
        renderScene={() => null}
      />
    ),
  };
}
it("attaches text, lets the user remove a file, and protects the remaining brief by default", async () => {
  const { submit, element } = kitchen();
  await using screen = await render(element);
  const input = screen.getByLabelText("Attach text or data files").first();
  const text = "Summarize by region";
  await userEvent.upload(input, [
    new File([text], "notes.txt"),
    new File(["n,x\n1,2"], "table.csv"),
  ]);
  const web = screen.getByRole("checkbox", {
    name: "Also allow public web research for this idea",
  });
  await expect.element(web).not.toBeChecked();
  await screen.getByRole("button", { name: "Remove table.csv" }).click();
  await screen.getByRole("textbox", { name: "Your idea" }).fill("Read this brief");
  await screen.getByRole("button", { name: "Start cooking" }).click();
  await vi.waitFor(() =>
    expect(submit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "start",
        idea: "Read this brief",
        references: [{ name: "notes.txt", content: text }],
        allowWebWithReferences: false,
      }),
    ),
  );
});
it("refuses a binary file and resets the web grant when adding another reference", async () => {
  const { element } = kitchen();
  await using screen = await render(element);
  const input = screen.getByLabelText("Attach text or data files").first();
  await userEvent.upload(input, new File([new Uint8Array([0, 255])], "bad.dat"));
  await expect.element(screen.getByRole("alert")).toBeVisible();
  expect(screen.getByRole("alert").element().textContent).toContain("nonempty");
  expect(screen.getByRole("button", { name: "Remove bad.dat" }).query()).toBeNull();
  await userEvent.upload(input, new File(["First"], "one.md"));
  const web = screen.getByRole("checkbox", {
    name: "Also allow public web research for this idea",
  });
  await screen.getByText("Also allow public web research for this idea").click();
  await expect.element(web).toBeChecked();
  await userEvent.upload(input, new File(["Next"], "more.md"));
  await expect.element(screen.getByRole("button", { name: "Remove more.md" })).toBeVisible();
  await expect.element(web).not.toBeChecked();
});
