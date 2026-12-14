import { parseMarkdownWithMath } from "@t3tools/shared/markdownMath";
import { parseUrl } from "@t3tools/shared/url";
import { createElement, Fragment, type ReactNode } from "react";

type DocumentNode = ReturnType<typeof parseMarkdownWithMath>["children"][number];

// Only project the text and known formatting. No model-authored HTML, automatic image loads,
// custom application protocols or links into the local filesystem in a research document.
function paragraph(node: DocumentNode, depth: number): ReactNode {
  if (depth > 40) return null;
  const children =
    "children" in node
      ? node.children.map((child, index) => (
          <Fragment key={child.position?.start.offset ?? index}>
            {paragraph(child, depth + 1)}
          </Fragment>
        ))
      : null;
  switch (node.type) {
    case "heading":
      return createElement(
        `h${node.depth}`,
        { className: "mt-5 font-semibold leading-snug first:mt-0" },
        children,
      );
    case "paragraph":
      return <p className="my-2 whitespace-pre-line">{children}</p>;
    case "break":
      return <br />;
    case "thematicBreak":
      return <hr className="my-5" />;
    case "blockquote":
      return <blockquote className="my-3 border-s-4 ps-4">{children}</blockquote>;
    case "code":
      return <pre className="my-3 overflow-auto rounded-lg bg-muted p-3 text-sm">{node.value}</pre>;
    case "inlineCode":
      return <code className="rounded bg-muted px-1">{node.value}</code>;
    case "emphasis":
      return <em>{children}</em>;
    case "delete":
      return <del>{children}</del>;
    case "strong":
      return <strong>{children}</strong>;
    case "list":
      return node.ordered ? (
        <ol className="my-3 list-decimal ps-6" start={node.start ?? 1}>
          {children}
        </ol>
      ) : (
        <ul className="my-3 list-disc ps-6">{children}</ul>
      );
    case "listItem":
      return (
        <li className="my-1">
          {node.checked === true ? "☑ " : node.checked === false ? "☐ " : ""}
          {children}
        </li>
      );
    case "link": {
      const url = parseUrl(node.url);
      return url && ["https:", "http:"].includes(url.protocol) && !url.username && !url.password ? (
        <a
          href={url.href}
          target="_blank"
          rel="noopener noreferrer"
          className="text-primary underline underline-offset-2"
        >
          {children}
        </a>
      ) : (
        children
      );
    }
    case "image":
    case "imageReference":
      return node.alt;
    case "table":
      return (
        <div className="my-4 overflow-x-auto">
          <table className="w-full text-sm">
            <tbody className="[&_tr:first-child]:bg-muted [&_tr:first-child]:font-semibold">
              {children}
            </tbody>
          </table>
        </div>
      );
    case "tableRow":
      return <tr>{children}</tr>;
    case "tableCell":
      return <td className="min-w-20 border p-2 align-top">{children}</td>;
    case "inlineMath":
      return `$${node.value}$`;
    case "math":
      return <pre>{node.value}</pre>;
    default:
      return "value" in node ? node.value : children;
  }
}

export function DocumentBody({ text, compact = false }: { text: string; compact?: boolean }) {
  const doc = parseMarkdownWithMath(text);
  return (
    <article
      dir="auto"
      className={
        compact
          ? "min-w-0 select-text wrap-anywhere [&_h1]:text-lg [&_h2]:text-base"
          : "mx-auto max-w-3xl select-text px-5 py-6 text-base leading-relaxed wrap-anywhere sm:px-10 [&_h1]:text-2xl [&_h2]:text-xl [&_h3]:text-lg"
      }
    >
      {doc.children.map((node, i) => (
        <Fragment key={node.position?.start.offset ?? i}>{paragraph(node, 0)}</Fragment>
      ))}
    </article>
  );
}
