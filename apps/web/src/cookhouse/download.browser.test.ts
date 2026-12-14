import { expect, it } from "vite-plus/test";
import { prepareDownload } from "./download";

const entry = (path: string, content = "", verified = true) => ({
  artifact: { path, verified },
  content,
});

it("returns the single file under its original name without running HTML", async () => {
  const html = "<script>throw new Error('should stay inert')</script>";
  const file = await prepareDownload([entry("site/index.html", html)]);
  expect(file?.name).toBe("index.html");
  expect(file?.type).toBe("application/octet-stream");
  expect(await file?.text()).toBe(html);
});

it("keeps relative paths, exact bytes and UTF-8 names together in a ZIP", async () => {
  const { default: Zip } = await import("jszip");
  const data = [
    entry("index.html", "<a href='data/été.csv'>📈</a>"),
    entry("data/été.csv", "a,b\r\n1,2\r\n"),
    entry("notes.md", "Instructions\n"),
  ];
  const file = await prepareDownload(data);
  expect(file?.type).toBe("application/zip");
  const bundle = await Zip.loadAsync(await file!.arrayBuffer(), { checkCRC32: true });
  expect(Object.keys(bundle.files)).toEqual(data.map(({ artifact }) => artifact.path));
  for (const { artifact, content } of data) {
    expect(await bundle.file(artifact.path)?.async("string")).toBe(content);
  }
});

it("rejects an entire ambiguous, unverified or unsafe download", async () => {
  const first = entry("Info.txt", "safe");
  for (const data of [
    [],
    [first, entry("notes.txt", "draft", false)],
    [first, entry("../notes.md")],
    [first, entry("info.txt")],
    [first, entry("info.txt/a")],
    [entry("a/b"), entry("A")],
    [entry("private.app/Contents/file.txt")],
    [entry("C:\\file.txt")],
    [entry("/absolute/path.csv")],
    [entry("aux.txt")],
  ]) {
    expect(await prepareDownload(data)).toBeNull();
  }
});
