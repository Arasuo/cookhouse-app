import { type CookhouseArtifact, isCookhouseFilePath } from "@t3tools/contracts";

type Entry = { artifact: Pick<CookhouseArtifact, "path" | "verified">; content: string };

// The server rechecks all digests in one delivery. Reject a malformed set as a whole
// before handing any potentially conflicting names to the archive writer.
export async function prepareDownload(files: readonly Entry[]): Promise<File | null> {
  const first = files[0];
  if (!first) return null;
  const paths = new Set<string>();
  const folders = new Set<string>();
  for (const { artifact } of files) {
    if (!artifact.verified || !isCookhouseFilePath(artifact.path)) return null;
    const path = artifact.path.toLowerCase();
    if (paths.has(path) || folders.has(path)) return null;
    const parts = path.split("/");
    for (let i = 1; i < parts.length; i++) {
      const parent = parts.slice(0, i).join("/");
      if (paths.has(parent)) return null;
      folders.add(parent);
    }
    paths.add(path);
  }
  if (files.length === 1) {
    return new File([first.content], first.artifact.path.split("/").at(-1)!, {
      type: "application/octet-stream",
    });
  }
  const { default: Zip } = await import("jszip");
  const archive = new Zip();
  for (const { artifact, content } of files) {
    archive.file(artifact.path, content, { createFolders: false });
  }
  const blob = await archive.generateAsync({ type: "blob", compression: "DEFLATE" });
  return new File([blob], "cookhouse.zip", { type: "application/zip" });
}

export function saveDownload(file: File) {
  const url = URL.createObjectURL(file);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = file.name;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
