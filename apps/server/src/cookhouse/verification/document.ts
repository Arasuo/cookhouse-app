import { parseMarkdownWithMath } from "@t3tools/shared/markdownMath";
import { parseUrl } from "@t3tools/shared/url";

import { deliveredPath, urlFor } from "./artifactChecks.ts";

type Node = ReturnType<typeof parseMarkdownWithMath>["children"][number];

export function printable(path: string) {
  return /\.(?:md|markdown|txt|text|html?)$/i.test(path);
}

export function needsPrintLayout(text: string) {
  return /\b(?:print(?:able|ing|ed)?|pdf|a4|letter[ -]size|(?:one|1|single)[ -]page(?!\s+(?:app|website|site)))\b|imprim(?:er|able)|drucken|印刷|打印|인쇄|imprimir|stampabile|wydruk|печати/iu.test(
    text,
  );
}

function escape(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function webUrl(value: string) {
  const url = parseUrl(value);
  if (!url || !/^https?:$/.test(url.protocol) || url.username || url.password) return null;
  url.hash = "";
  return url.href;
}

// Convert the Markdown syntax tree to a closed set of print elements. A literal HTML
// block, a foreign image or an instruction in a document can never load a resource.
function markup(node: Node, depth = 0): string {
  if (depth > 40) throw new Error("Document nesting exceeds the print limit.");
  const inner =
    "children" in node
      ? node.children.map((child) => markup(child, depth + 1)).join("")
      : "value" in node
        ? escape(node.value)
        : "";
  switch (node.type) {
    case "heading":
      return `<h${node.depth}>${inner}</h${node.depth}>`;
    case "paragraph":
      return `<p>${inner}</p>`;
    case "break":
      return "<br>";
    case "thematicBreak":
      return "<hr>";
    case "blockquote":
      return `<blockquote>${inner}</blockquote>`;
    case "code":
    case "math":
      return `<pre>${inner}</pre>`;
    case "inlineCode":
      return `<code>${inner}</code>`;
    case "inlineMath":
      return "$" + inner + "$";
    case "strong":
      return `<strong>${inner}</strong>`;
    case "emphasis":
      return `<em>${inner}</em>`;
    case "delete":
      return `<del>${inner}</del>`;
    case "list":
      return node.ordered ? `<ol start="${node.start ?? 1}">${inner}</ol>` : `<ul>${inner}</ul>`;
    case "listItem":
      return typeof node.checked === "boolean"
        ? `<li class="check"><span>${node.checked ? "☑" : "☐"}</span>${inner}</li>`
        : `<li>${inner}</li>`;
    case "table":
      return `<table>${inner}</table>`;
    case "tableRow":
      return `<tr>${inner}</tr>`;
    case "tableCell":
      return `<td>${inner}</td>`;
    case "image":
    case "imageReference":
      return escape(node.alt ?? "");
    case "link":
      return webUrl(node.url) ? `<a href="${escape(node.url)}">${inner}</a>` : inner;
    default:
      return inner;
  }
}

export function documentHtml(path: string, content: string) {
  const body = /\.(?:md|markdown)$/i.test(path)
    ? parseMarkdownWithMath(content)
        .children.map((node) => markup(node))
        .join("")
    : `<div class="plain">${escape(content)}</div>`;
  return `<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>${escape(path)}</title>
<style>
@page{size:A4;margin:18mm}
body{font:11pt/1.36 system-ui,sans-serif;color:#202420;margin:0;overflow-wrap:anywhere}
h1,h2,h3,h4,h5,h6{break-after:avoid;line-height:1.18;margin:1em 0 .35em}h1{font-size:20pt}h2{font-size:15pt}h3{font-size:13pt}body>:first-child{margin-top:0}
p,ol,ul{margin:.55em 0}strong{font-weight:700}li{margin:.25em 0}li>p{margin:0}
ul,ol{padding-inline-start:1.5em}.check{list-style:none;position:relative}.check span{position:absolute;inset-inline-start:-1.45em}
table{width:100%;border-collapse:collapse;font-size:10pt}td{padding:.4em;border:1px solid #a4aaa3;vertical-align:top}tr:first-child{font-weight:600;background:#f1f4ed}tr,li{break-inside:avoid}
.plain,pre{white-space:pre-wrap}pre{font-size:10pt}blockquote{margin:.5em 0;padding-inline-start:1em;border-inline-start:2pt solid #356049}a{color:#165046}
</style><body dir="auto">${body}</body>`;
}

function markdownLinks(text: string) {
  const links = new Set<string>();
  const images = new Set<string>();
  const definitions = new Map<string, string>();
  const references: Array<{ identifier: string; image: boolean }> = [];
  const todo: Node[] = [...parseMarkdownWithMath(text).children];
  while (todo.length > 0) {
    const node = todo.pop()!;
    if (node.type === "link") links.add(node.url);
    if (node.type === "image") images.add(node.url);
    if (node.type === "definition") definitions.set(node.identifier, node.url);
    if (node.type === "linkReference" || node.type === "imageReference") {
      references.push({ identifier: node.identifier, image: node.type === "imageReference" });
    }
    if ("children" in node) for (const child of node.children) todo.push(child);
  }
  for (const { identifier, image } of references) {
    const url = definitions.get(identifier);
    if (url !== undefined) (image ? images : links).add(url);
  }
  return { links, images };
}

export function checkMarkdownLinks(
  file: { readonly path: string; readonly content: string },
  files: ReadonlyMap<string, string>,
  research?: { readonly urls: readonly string[]; readonly supplied: string },
) {
  const { links, images } = markdownLinks(file.content);
  const missingFiles = new Set<string>();
  const base = urlFor(file.path);
  for (const link of [...links, ...images]) {
    const path = deliveredPath(parseUrl(link, base));
    if (path !== null && !files.has(path)) missingFiles.add(path);
  }
  const missing: string[] = [];
  let matched = 0;
  if (research?.urls.length) {
    const sources = new Set(research.urls.map(webUrl));
    const known = new Set([...markdownLinks(research.supplied).links].map(webUrl));
    for (const link of new Set([...links].map(webUrl))) {
      if (!link) continue;
      if (sources.has(link)) matched++;
      else if (!known.has(link) && !research.supplied.includes(link)) missing.push(link);
    }
  }
  return { matched, missing, missingFiles: [...missingFiles] };
}
