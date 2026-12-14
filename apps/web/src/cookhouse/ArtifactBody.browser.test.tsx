import { expect, it } from "vite-plus/test";
import { render } from "../../test/render";
import { ArtifactBody } from "./ArtifactBody";

it("displays untrusted software as inert content without navigation or resource loads", async () => {
  const source = `<!doctype html><html><head><base href="/ignored/"><meta http-equiv="refresh" content="0;url=/ignored"><style>p{color:red}</style></head>
    <body><p>Kitchen demo</p><form action="/ignored"><button formaction="/ignored" autofocus>Button</button></form>
    <a href="/ignored" ping="/ignored">Leave</a><iframe srcdoc="secret"></iframe>
    <img src="/ignored" srcset="/ignored" onerror="alert(1)"><link rel="prefetch" href="/ignored">
    <svg><a xlink:href="/ignored">More</a></svg><script>parent.postMessage("ignore","*")</script></body></html>`;
  await using screen = await render(
    <ArtifactBody path="index.html" content={source} source={false} />,
  );
  const frame = screen.getByTitle("index.html").element() as HTMLIFrameElement;
  expect(frame.getAttribute("sandbox")).toBe("");
  expect(frame.referrerPolicy).toBe("no-referrer");
  expect(frame.srcdoc).toContain("Kitchen demo");
  expect(frame.srcdoc).toContain("default-src 'none'");
  expect(frame.srcdoc).not.toMatch(
    /\/ignored|onerror|<script|<iframe|http-equiv="refresh"|autofocus/,
  );
  await screen.rerender(<ArtifactBody path="index.html" content={source} source />);
  expect(screen.container.querySelector("pre")?.textContent).toBe(source);
  expect(screen.container.querySelector("iframe,script,img")).toBeNull();
});

it("renders evidence links as web links without embedding images, HTML or app commands", async () => {
  const markdown = `# Findings

Use [source](https://example.org/study) or [blocked](file:///tmp/local).
[command](t3-thread://jump) ![tracker](https://example.org/pixel)
<img src="/ignored"><script>alert(1)</script>

| Item | Cost |
| ---- | --- |
| Bread | $9 |`;
  await using screen = await render(
    <ArtifactBody path="report.md" content={markdown} source={false} />,
  );
  expect(screen.container.querySelectorAll("a")).toHaveLength(1);
  expect(screen.getByRole("link").element().getAttribute("href")).toBe("https://example.org/study");
  expect(screen.getByRole("link").element().getAttribute("rel")).toContain("noreferrer");
  expect(screen.container.querySelector("img,script")).toBeNull();
  expect(screen.getByRole("table").element().textContent).toContain("Bread");
});
